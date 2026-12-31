package dev.hylo.app;

import android.view.PixelCopy;
import java.util.Arrays;

/** Runs on the build JDK, with the Android SDK's constants and no emulator. */
public final class FirstPictureTest {
  public static void main(String[] args) {
    int[] pixels = new int[64];
    Arrays.fill(pixels, 0xff000000);
    HyloActivity.FirstPicture picture = new HyloActivity.FirstPicture();
    assert !picture.ready(PixelCopy.ERROR_SOURCE_NO_DATA, pixels, 100);
    assert !picture.ready(PixelCopy.ERROR_TIMEOUT, pixels, 150);
    assert !picture.ready(PixelCopy.SUCCESS, pixels, 250);
    pixels[63] = 0xff010000;
    assert picture.ready(PixelCopy.SUCCESS, pixels, 251);

    picture = new HyloActivity.FirstPicture();
    assert picture.ready(PixelCopy.SUCCESS, pixels, 100);
    assert !picture.ready(PixelCopy.ERROR_SOURCE_NO_DATA, pixels, 100);
    assert picture.ready(PixelCopy.ERROR_SOURCE_INVALID, pixels, 100);
    assert picture.ready(PixelCopy.ERROR_DESTINATION_INVALID, pixels, 100);

    // A deliberately black page must not have to animate to become visible.
    Arrays.fill(pixels, 0xff000000);
    assert !picture.ready(PixelCopy.SUCCESS, pixels, 200);
    assert !picture.ready(PixelCopy.SUCCESS, pixels, 300);
    assert picture.ready(PixelCopy.SUCCESS, pixels, 350);
  }
}
