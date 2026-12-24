package dev.hylo.hermes.test;

import android.os.Bundle;
import android.system.Os;
import android.system.OsConstants;
import java.io.File;
import java.io.FileDescriptor;

/** Runs app.hbc of the assets, or the linked program when there is none. What it prints is in files/output.txt, because the
 *  system's log drops long lines. */
public class TestActivity extends dev.hylo.app.HyloActivity {
  @Override
  protected void onCreate(Bundle state) {
    try {
      File output = new File(getFilesDir(), "output.txt");
      FileDescriptor file = Os.open(output.getPath(),
          OsConstants.O_WRONLY | OsConstants.O_CREAT | OsConstants.O_TRUNC, 0600);
      Os.dup2(file, 1);
      Os.dup2(file, 2);
    } catch (Exception error) {
      throw new RuntimeException(error);
    }
    super.onCreate(state);
  }

  @Override
  protected String[] getLibraries() {
    return new String[] {"SDL3", "main"};
  }

  @Override
  protected String[] getArguments() {
    try {
      getAssets().openFd("app.hbc").close();
      return new String[] {"/android_asset/app.hbc"};
    } catch (java.io.IOException none) {
      return new String[] {};
    }
  }
}
