package dev.hylo.app;

import android.content.Context;
import android.content.pm.PackageManager;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** The page's requests, on the system's HTTP client. net-android.cpp calls it and is called. */
final class HyloNet {
  static native void head(int id, int status, String text, String[] headers);

  /** Waits while the page has enough to read. False when it wants no more. */
  static native boolean body(int id, ByteBuffer bytes, int size);

  static native void end(int id, String error);

  /** One request, which can be stopped before its thread runs. */
  private static final class Work {
    HttpURLConnection connection;
    boolean stopped;

    synchronized boolean uses(HttpURLConnection made) {
      connection = made;
      return !stopped;
    }

    synchronized HttpURLConnection stop() {
      stopped = true;
      return connection;
    }
  }

  private static final Map<Integer, Work> open = new ConcurrentHashMap<>();
  /** Six requests at a time for each server, as in a browser. */
  private static final Map<String, ExecutorService> servers = new HashMap<>();

  private static ExecutorService threads(String server, int count) {
    synchronized (servers) {
      ExecutorService found = servers.get(server);
      if (found != null) return found;
      ThreadPoolExecutor made =
          new ThreadPoolExecutor(count, count, 10, TimeUnit.SECONDS, new LinkedBlockingQueue<>());
      made.allowCoreThreadTimeOut(true);
      servers.put(server, made);
      return made;
    }
  }

  static String refusal(Context app) {
    return app.checkSelfPermission("android.permission.INTERNET") == PackageManager.PERMISSION_GRANTED
        ? "" : "the app was built without the network";
  }

  static void start(int id, String address, String method, String[] headers, byte[] sent) {
    Work work = new Work();
    open.put(id, work);
    URL url;
    try {
      url = new URL(address);
    } catch (IOException error) {
      open.remove(id);
      end(id, error.toString());
      return;
    }
    Runnable task = () -> {
      String failure = "";
      try {
        run(id, work, url, method, headers, sent);
      } catch (Exception | OutOfMemoryError error) {
        failure = error.toString();
      }
      open.remove(id);
      end(id, failure);
    };
    try {
      threads(url.getAuthority(), 6).execute(task);
    } catch (OutOfMemoryError error) {
      open.remove(id);
      throw error;
    }
  }

  private static void run(int id, Work work, URL url, String method, String[] headers, byte[] sent)
      throws IOException {
    HttpURLConnection connection = (HttpURLConnection) url.openConnection();
    if (!work.uses(connection)) return;
    try {
      connection.setInstanceFollowRedirects(false);
      connection.setUseCaches(false);
      connection.setConnectTimeout(60_000);
      connection.setReadTimeout(300_000);
      connection.setRequestMethod(method);
      for (int index = 0; index + 1 < headers.length; index += 2)
        connection.addRequestProperty(headers[index], headers[index + 1]);
      if (sent != null) {
        connection.setDoOutput(true);
        connection.setFixedLengthStreamingMode(sent.length);
        try (OutputStream out = connection.getOutputStream()) {
          out.write(sent);
        }
      }
      int status = connection.getResponseCode();
      if (status < 0) throw new IOException("the answer is not HTTP");
      List<String> list = new ArrayList<>();
      for (int index = 0; ; index++) {
        String value = connection.getHeaderField(index);
        if (value == null) break;
        String name = connection.getHeaderFieldKey(index);
        if (name == null) continue;
        list.add(name);
        list.add(value);
      }
      String text = connection.getResponseMessage();
      head(id, status, text == null ? "" : text, list.toArray(new String[0]));
      InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
      if (in == null) return;
      byte[] part = new byte[1 << 16];
      ByteBuffer shared = ByteBuffer.allocateDirect(part.length);
      for (int size; (size = in.read(part)) >= 0; ) {
        shared.clear();
        shared.put(part, 0, size);
        if (!body(id, shared, size)) return;
      }
      // At its end the connection can serve the next request.
      in.close();
      connection = null;
    } finally {
      if (connection != null) connection.disconnect();
    }
  }

  static void stop(int id) {
    Work work = open.remove(id);
    if (work == null) return;
    HttpURLConnection connection = work.stop();
    // It can write to the network, which the thread of the page may not do.
    if (connection != null) threads("", 1).execute(connection::disconnect);
  }
}
