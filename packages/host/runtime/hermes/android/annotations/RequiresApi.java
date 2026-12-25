package androidx.annotation;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

/** Hermes' classes for Intl name it. It leaves nothing in the app. */
@Retention(RetentionPolicy.SOURCE)
public @interface RequiresApi {
  int api() default 1;

  int value() default 1;
}
