package dev.hylo.app;

import android.security.NetworkSecurityPolicy;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.Semaphore;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/** The connection of a WebSocket. stream-android.cpp calls it and is called. One thread reads and
 *  one writes. */
final class HyloStream {
  static native void opened(int id);

  /** False when the page has enough to read. `more` goes on. */
  static native boolean data(int id, ByteBuffer bytes, int size);

  static native void written(int id);

  static native void ended(int id, String error);

  private static final Map<Integer, HyloStream> open = new ConcurrentHashMap<>();
  private static final byte[] END = new byte[0];

  private final int id;
  private final LinkedBlockingQueue<byte[]> writes = new LinkedBlockingQueue<>();
  private final Semaphore room = new Semaphore(0);
  private Socket socket;
  private boolean stopped;
  private volatile String failure;

  private HyloStream(int id) {
    this.id = id;
  }

  static void start(int id, String host, int port, boolean encrypted) {
    HyloStream made = new HyloStream(id);
    open.put(id, made);
    try {
      new Thread(() -> made.run(host, port, encrypted), "HyloStream").start();
    } catch (OutOfMemoryError error) {
      open.remove(id);
      throw error;
    }
  }

  static void write(int id, byte[] bytes) {
    HyloStream found = open.get(id);
    if (found != null) found.writes.add(bytes);
  }

  static void more(int id) {
    HyloStream found = open.get(id);
    if (found != null) found.room.release();
  }

  static void close(int id) {
    write(id, END);
  }

  static void stop(int id) {
    HyloStream found = open.get(id);
    // It can write to the network, which the thread of the page may not do.
    if (found == null) return;
    try {
      new Thread(found::shut, "HyloStream end").start();
    } catch (OutOfMemoryError error) {
      // The thread that writes does it, after the writes that wait.
      found.writes.add(END);
    }
  }

  /** Every read and write that waits ends with an error. */
  private void shut() {
    Socket own;
    synchronized (this) {
      stopped = true;
      own = socket;
    }
    room.release();
    try {
      if (own != null) own.close();
    } catch (IOException error) {
      // It is closed.
    }
  }

  private synchronized void uses(Socket made) throws IOException {
    socket = made;
    if (stopped) throw new IOException("the page ended it");
  }

  private Socket connect(String host, int port) throws IOException {
    IOException reason = null;
    // The first address can be one that this network does not reach.
    for (InetAddress address : InetAddress.getAllByName(host)) {
      Socket made = new Socket();
      uses(made);
      try {
        made.connect(new InetSocketAddress(address, port), 20_000);
        return made;
      } catch (IOException error) {
        made.close();
        reason = error;
      }
    }
    throw reason;
  }

  private void run(String host, int port, boolean encrypted) {
    String error = "";
    try {
      if (!encrypted && !NetworkSecurityPolicy.getInstance().isCleartextTrafficPermitted(host))
        throw new IOException("this app may use only encrypted connections");
      Socket made = connect(host, port);
      made.setTcpNoDelay(true);
      made.setKeepAlive(true);
      if (encrypted) {
        SSLSocketFactory factory = (SSLSocketFactory) SSLSocketFactory.getDefault();
        SSLSocket secure = (SSLSocket) factory.createSocket(made, host, port, true);
        uses(secure);
        // A socket checks only the certificate's issuer by itself.
        SSLParameters parameters = secure.getSSLParameters();
        parameters.setEndpointIdentificationAlgorithm("HTTPS");
        secure.setSSLParameters(parameters);
        secure.setSoTimeout(60_000);
        secure.startHandshake();
        secure.setSoTimeout(0);
        made = secure;
      }
      OutputStream out = made.getOutputStream();
      new Thread(() -> writeAll(out), "HyloStream writes").start();
      opened(id);
      InputStream in = made.getInputStream();
      byte[] part = new byte[1 << 16];
      ByteBuffer shared = ByteBuffer.allocateDirect(part.length);
      for (int size; (size = in.read(part)) >= 0; ) {
        shared.clear();
        shared.put(part, 0, size);
        if (!data(id, shared, size)) room.acquire();
      }
    } catch (Exception | OutOfMemoryError caught) {
      error = failure != null ? failure : caught.toString();
    }
    open.remove(id);
    writes.add(END);
    shut();
    ended(id, error);
  }

  private void writeAll(OutputStream out) {
    try {
      for (byte[] bytes; (bytes = writes.take()) != END; ) {
        out.write(bytes);
        written(id);
      }
    } catch (Exception | OutOfMemoryError error) {
      failure = error.toString();
    }
    shut();
  }
}
