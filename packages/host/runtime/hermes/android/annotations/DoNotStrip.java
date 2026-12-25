package com.facebook.proguard.annotations;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

/** Hermes' classes for Intl name it. It leaves nothing in the app. */
@Retention(RetentionPolicy.SOURCE)
public @interface DoNotStrip {}
