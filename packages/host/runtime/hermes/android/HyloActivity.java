package dev.hylo.app;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.SurfaceHolder;
import android.view.ViewTreeObserver;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.libsdl.app.SDLActivity;
import org.libsdl.app.SDLSurface;

/**
 * SDL's activity, with the page at its place on the screen. The status bar never
 * covers the page. With viewport-fit=cover the page goes under the navigation bar
 * and the display's cutouts, and `safeArea` says how far. Without it the page is
 * inside of them. window-android.c calls these methods.
 */
public class HyloActivity extends SDLActivity {
  private boolean fitted;
  private boolean covers;
  private volatile int[] safe = new int[4];
  private final Object drawing = new Object();
  private boolean draws;

  /** The view that waits for the last frame before the system takes its window. */
  private class View extends SDLSurface {
    View(Context context) {
      super(context);
    }

    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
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
  protected SDLSurface createSDLSurface(Context context) {
    return new View(context);
  }

  /** Called when the app makes its surface, and when it has given it back. */
  public void setDraws(boolean now) {
    synchronized (drawing) {
      draws = now;
      drawing.notifyAll();
    }
  }

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    if (mLayout == null) return;
    mLayout.setOnApplyWindowInsetsListener((view, insets) -> {
      place(insets);
      return insets;
    });
  }

  private void place(WindowInsets insets) {
    if (!fitted || insets == null) return;
    int left, top, right, bottom, status;
    if (Build.VERSION.SDK_INT >= 30) {
      Insets all = insets.getInsets(WindowInsets.Type.statusBars()
          | WindowInsets.Type.navigationBars() | WindowInsets.Type.displayCutout());
      left = all.left;
      top = all.top;
      right = all.right;
      bottom = all.bottom;
      status = insets.getInsets(WindowInsets.Type.statusBars()).top;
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
  public void fit(boolean cover, int color) {
    CountDownLatch placed = new CountDownLatch(1);
    runOnUiThread(() -> {
      fitted = true;
      covers = cover;
      mLayout.setBackgroundColor(color | 0xff000000);
      // Older themes have black bars. The page or its colour is behind these.
      getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
      getWindow().setStatusBarColor(Color.TRANSPARENT);
      getWindow().setNavigationBarColor(Color.TRANSPARENT);
      if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
      if (Build.VERSION.SDK_INT >= 30) {
        getWindow().setDecorFitsSystemWindows(false);
        WindowInsetsController bars = getWindow().getInsetsController();
        int brightness = (color >> 16 & 255) * 3 + (color >> 8 & 255) * 6 + (color & 255);
        int dark = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS;
        if (bars != null) bars.setSystemBarsAppearance(brightness > 1500 ? dark : 0, dark);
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

  /** What covers the page: top, right, bottom and left, in pixels. */
  public int[] safeArea() {
    return safe;
  }
}
