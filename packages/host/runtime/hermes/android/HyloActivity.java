package dev.hylo.app;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import android.system.ErrnoException;
import android.system.Os;
import android.util.TypedValue;
import android.view.DisplayCutout;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.PixelCopy;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.ImageView;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.libsdl.app.SDLActivity;
import org.libsdl.app.SDLSurface;

/**
 * SDL's activity, with the page at its place on the screen. The system's bars are
 * hidden unless the page asks for them, and a swipe from an edge shows them for a
 * moment over the page. With viewport-fit=cover the page goes under the display's
 * cutouts and a visible navigation bar, and `safeArea` says how far. Without it the
 * page is inside of them. A visible status bar never covers the page.
 * window-android.c calls these methods.
 */
public class HyloActivity extends SDLActivity {
  private boolean fitted;
  private boolean covers;
  // Hidden from the first frame, before the page has said what it wants.
  private boolean bars;
  private volatile int[] safe = new int[4];
  private volatile int[] visible;
  private final Object drawing = new Object();
  private boolean draws;
  private Launch launch;

  // SDL needs layout and pre-draw to start the app. Keep Android's launch view
  // above it instead of withholding pre-draw. The surface exists well before
  // Vulkan queues its first buffer, so setDraws(true) alone is too early.
  private final class Launch {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Bitmap sample = Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888);
    private final int[] pixels = new int[64];
    private final FirstPicture first = new FirstPicture();
    private Runnable remove;

    void show() {
      if (Build.VERSION.SDK_INT >= 31) {
        getSplashScreen().setOnExitAnimationListener(view -> {
          getSplashScreen().clearOnExitAnimationListener();
          if (launch == this) remove = view::remove;
          else view.remove();
        });
      } else {
        // Before Android 12 only the themed window background is automatic.
        ImageView cover = new ImageView(HyloActivity.this);
        TypedValue background = new TypedValue();
        getTheme().resolveAttribute(android.R.attr.windowBackground, background, true);
        cover.setBackgroundResource(background.resourceId);
        cover.setScaleType(ImageView.ScaleType.CENTER);
        cover.setImageResource(getApplicationInfo().icon);
        mLayout.addView(cover, -1, -1);
        remove = () -> mLayout.removeView(cover);
      }
      // A broken app or driver must not leave an opaque view over an error.
      ui.postDelayed(HyloActivity.this::finishLaunch, 10000);
    }

    void check() {
      if (launch != this) return;
      Surface surface = mSurface.getHolder().getSurface();
      if (!surface.isValid()) {
        finishLaunch();
        return;
      }
      try {
        // Copy SDL's buffer, never the window containing our own launch view.
        // Only one tiny read can be outstanding, and only during startup.
        PixelCopy.request(surface, sample, result -> {
          if (launch != this) return;
          if (result == PixelCopy.SUCCESS) sample.getPixels(pixels, 0, 8, 0, 0, 8, 8);
          if (first.ready(result, pixels, SystemClock.uptimeMillis())) finishLaunch();
          else ui.postDelayed(this::check, 24);
        }, ui);
      } catch (IllegalArgumentException lost) {
        finishLaunch();
      }
    }

    void close() {
      ui.removeCallbacksAndMessages(null);
      // A transferred system splash can arrive after the page. Its listener
      // must still remove that late view. onDestroy handles absent splashes.
      if (remove != null) remove.run();
    }
  }

  // Some drivers queue an all-black clear first. Let real black scenes open
  // too, even when the app deliberately presents just one static picture.
  static final class FirstPicture {
    private long blackUntil = -1;

    boolean ready(int result, int[] pixels, long now) {
      if (result == PixelCopy.ERROR_SOURCE_NO_DATA || result == PixelCopy.ERROR_TIMEOUT) return false;
      if (result != PixelCopy.SUCCESS) return true;
      for (int pixel : pixels) if ((pixel & 0xffffff) != 0) return true;
      if (blackUntil < 0) blackUntil = now + 150;
      return now >= blackUntil;
    }
  }

  private void finishLaunch() {
    Launch pending = launch;
    launch = null;
    if (pending != null) pending.close();
  }

  @Override
  protected void onPause() {
    finishLaunch();
    super.onPause();
  }

  @Override
  protected void onDestroy() {
    finishLaunch();
    if (Build.VERSION.SDK_INT >= 31) getSplashScreen().clearOnExitAnimationListener();
    super.onDestroy();
  }

  /** The view that waits for the last frame before the system takes its window. */
  private class PageSurface extends SDLSurface {
    PageSurface(Context context) {
      super(context);
      // Android draws a ring around the view that has the focus after a key or a gamepad's button.
      setDefaultFocusHighlightEnabled(false);
    }

    @Override
    public boolean onTouch(View view, MotionEvent event) {
      // Deliver moves to SDL without waiting for Android's next UI frame. One request
      // covers all fingers in this gesture and expires on the final up or cancel.
      if (event.getActionMasked() == MotionEvent.ACTION_DOWN
          && event.isFromSource(InputDevice.SOURCE_TOUCHSCREEN)) {
        requestUnbufferedDispatch(event);
      }
      return super.onTouch(view, event);
    }

    // The hint belongs to the surface. A replacement after resume needs its own.
    @Override
    public void surfaceCreated(SurfaceHolder holder) {
      super.surfaceCreated(holder);
      if (Build.VERSION.SDK_INT < 30) return;
      try {
        Bundle data = getPackageManager()
            .getApplicationInfo(getPackageName(), PackageManager.GET_META_DATA).metaData;
        int rate = data == null ? 0 : data.getInt("dev.hylo.frameRate", 0);
        if (rate > 0) {
          holder.getSurface().setFrameRate(rate, Surface.FRAME_RATE_COMPATIBILITY_DEFAULT);
        }
      } catch (PackageManager.NameNotFoundException ignored) {
        // Stay on the system default if the package is no longer available.
      }
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
      finishLaunch();
      mNextNativeState = NativeState.PAUSED;
      handleNativeState();
      long end = SystemClock.uptimeMillis() + 1000;
      synchronized (drawing) {
        while (draws && SystemClock.uptimeMillis() < end) {
          try {
            drawing.wait(100);
          } catch (InterruptedException error) {
            break;
          }
        }
      }
      super.surfaceDestroyed(holder);
    }
  }

  @Override
  protected String[] getLibraries() {
    return new String[] {"SDL3", "main"};
  }

  /** The program is bytecode in the assets, or inside the library. */
  @Override
  protected String[] getArguments() {
    try {
      getAssets().openFd("app.hbc").close();
      return new String[] {"/android_asset/app.hbc"};
    } catch (java.io.IOException none) {
      return new String[] {};
    }
  }

  /**
   * Runs the app in a thread of its own, as SDL's has the 1 MB of a Java thread, which 300
   * nested boxes fill. The memory is only taken when it is used.
   */
  @Override
  protected void main() {
    Thread app = new Thread(null, this::runApp, "Hylo", 8 << 20);
    app.start();
    boolean ended = false;
    while (!ended) {
      try {
        app.join();
        ended = true;
      } catch (InterruptedException error) {
        // SDL waits for this thread, so it may not end before the app.
      }
    }
  }

  private void runApp() {
    Process.setThreadPriority(Process.THREAD_PRIORITY_DISPLAY);
    nativeInitMainThread();
    super.main();
    nativeCleanupMainThread();
  }

  @Override
  protected SDLSurface createSDLSurface(Context context) {
    return new PageSurface(context);
  }

  /** Called when the app makes its surface, and when it has given it back. */
  public void setDraws(boolean now) {
    synchronized (drawing) {
      draws = now;
      drawing.notifyAll();
    }
    runOnUiThread(() -> {
      if (!now) finishLaunch();
      else if (launch != null) launch.check();
    });
  }

  @Override
  protected void onCreate(Bundle state) {
    // `hylo dev` starts a debug app with its port.
    String port = getIntent().getStringExtra("hylo_dev");
    if (port != null && (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
      try {
        Os.setenv("HYLO_DEV", port, true);
      } catch (ErrnoException error) {
        throw new RuntimeException(error);
      }
    }
    super.onCreate(state);
    if (mLayout == null) return;
    launch = new Launch();
    launch.show();
    if (Build.VERSION.SDK_INT >= 28) {
      // The page or its colour goes beside the cutout, and not the system's black.
      WindowManager.LayoutParams window = getWindow().getAttributes();
      window.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= 30
          ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
          : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
      getWindow().setAttributes(window);
    }
    showBars();
    mLayout.setOnApplyWindowInsetsListener((view, insets) -> {
      place(insets);
      return insets;
    });
    // The system moves the whole window up for the keyboard, in steps. Each one draws the
    // views, and their new place is known after it.
    mLayout.getViewTreeObserver().addOnPreDrawListener(() -> {
      mLayout.post(this::findVisible);
      return true;
    });
  }

  /** SDL would show the bars when it makes its window, and wait for a new size. */
  @Override
  protected boolean sendCommand(int command, Object data) {
    return command == COMMAND_CHANGE_WINDOW_STYLE || super.sendCommand(command, data);
  }

  /** The system shows the bars again for a dialog, the keyboard and other apps. */
  @Override
  public void onWindowFocusChanged(boolean focus) {
    super.onWindowFocusChanged(focus);
    if (focus) showBars();
  }

  @Override
  public void onSystemUiVisibilityChange(int visibility) {
    if (Build.VERSION.SDK_INT < 30 && hasWindowFocus()) showBars();
  }

  /** Show or hide the bars, as the page wants. */
  private void showBars() {
    View decor = getWindow().getDecorView();
    if (Build.VERSION.SDK_INT >= 30) {
      WindowInsetsController system = getWindow().getInsetsController();
      if (system == null) return;
      system.setSystemBarsBehavior(
          WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
      if (bars) system.show(WindowInsets.Type.systemBars());
      else system.hide(WindowInsets.Type.systemBars());
      return;
    }
    int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
    if (!bars) {
      flags |= View.SYSTEM_UI_FLAG_FULLSCREEN
          | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
          | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
    }
    if (decor.getSystemUiVisibility() != flags) decor.setSystemUiVisibility(flags);
  }

  private void place(WindowInsets insets) {
    if (!fitted || insets == null) return;
    int left, top, right, bottom, status;
    if (!bars && !isInMultiWindowMode()) {
      // Hidden bars take no place, also while a swipe shows them. The cutout does.
      left = top = right = bottom = status = 0;
      DisplayCutout cutout = Build.VERSION.SDK_INT >= 28 ? insets.getDisplayCutout() : null;
      if (cutout != null) {
        left = cutout.getSafeInsetLeft();
        top = cutout.getSafeInsetTop();
        right = cutout.getSafeInsetRight();
        bottom = cutout.getSafeInsetBottom();
      }
    } else if (Build.VERSION.SDK_INT >= 30) {
      Insets all = insets.getInsets(WindowInsets.Type.statusBars()
          | WindowInsets.Type.navigationBars() | WindowInsets.Type.displayCutout());
      left = all.left;
      top = all.top;
      right = all.right;
      bottom = all.bottom;
      // The bar's own height can be less than the cutout that it is drawn beside.
      status = insets.isVisible(WindowInsets.Type.statusBars()) ? top : 0;
    } else {
      left = insets.getSystemWindowInsetLeft();
      top = status = insets.getSystemWindowInsetTop();
      right = insets.getSystemWindowInsetRight();
      bottom = insets.getSystemWindowInsetBottom();
    }
    if (covers) {
      mLayout.setPadding(0, status, 0, 0);
      safe = new int[] {Math.max(0, top - status), right, bottom, left};
    } else {
      mLayout.setPadding(left, top, right, bottom);
      safe = new int[4];
    }
  }

  /** Called before SDL has a window. Returns when the view has its new size. */
  public void fit(boolean cover, int color, boolean showsBars) {
    CountDownLatch placed = new CountDownLatch(1);
    runOnUiThread(() -> {
      fitted = true;
      covers = cover;
      bars = showsBars;
      showBars();
      mLayout.setBackgroundColor(color | 0xff000000);
      // Older themes have black bars. The page or its colour is behind these.
      getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
      getWindow().setStatusBarColor(Color.TRANSPARENT);
      getWindow().setNavigationBarColor(Color.TRANSPARENT);
      if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
      if (Build.VERSION.SDK_INT >= 30) {
        getWindow().setDecorFitsSystemWindows(false);
        WindowInsetsController system = getWindow().getInsetsController();
        int brightness = (color >> 16 & 255) * 3 + (color >> 8 & 255) * 6 + (color & 255);
        int dark = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS;
        if (system != null) system.setSystemBarsAppearance(brightness > 1500 ? dark : 0, dark);
      }
      place(mLayout.getRootWindowInsets());
      // SDL's view tells SDL its new size in a listener of the same kind, which was here first.
      ViewTreeObserver observer = mLayout.getViewTreeObserver();
      observer.addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
        @Override
        public boolean onPreDraw() {
          mLayout.getViewTreeObserver().removeOnPreDrawListener(this);
          placed.countDown();
          return true;
        }
      });
      mLayout.requestLayout();
      mLayout.invalidate();
    });
    try {
      placed.await(1, TimeUnit.SECONDS);
    } catch (InterruptedException error) {
      Thread.currentThread().interrupt();
    }
  }

  /** Find what the keyboard leaves free of the page. */
  private void findVisible() {
    if (mSurface == null) return;
    int[] at = new int[2];
    mSurface.getLocationOnScreen(at);
    int height = getWindow().getDecorView().getHeight();
    int keyboard;
    WindowInsets insets = mLayout.getRootWindowInsets();
    if (Build.VERSION.SDK_INT >= 30) {
      keyboard = insets == null ? 0 : insets.getInsets(WindowInsets.Type.ime()).bottom;
    } else {
      Rect free = new Rect();
      mLayout.getWindowVisibleDisplayFrame(free);
      keyboard = height - free.bottom;
      // A navigation bar is lower than any keyboard.
      if (keyboard < height / 6) keyboard = 0;
    }
    int top = Math.max(0, -at[1]);
    int end = Math.min(mSurface.getHeight(), height - keyboard - at[1]);
    visible = keyboard == 0
        ? null
        : new int[] {0, top, mSurface.getWidth(), Math.max(0, end - top)};
  }

  /** What the keyboard leaves free of the page: left, top, width and height in pixels, or null. */
  public int[] visibleArea() {
    return visible;
  }

  /** What covers the page: top, right, bottom and left, in pixels. */
  public int[] safeArea() {
    return safe;
  }
}
