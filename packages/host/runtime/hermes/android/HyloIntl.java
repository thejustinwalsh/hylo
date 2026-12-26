package dev.hylo.app;

import android.icu.text.PluralRules;
import android.icu.util.ULocale;
import com.facebook.hermes.intl.Collator;
import com.facebook.hermes.intl.DateTimeFormat;
import com.facebook.hermes.intl.Intl;
import com.facebook.hermes.intl.JSRangeErrorException;
import com.facebook.hermes.intl.NumberFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Hermes' classes for Intl, for intl-android.cpp. Everything goes over as strings: an option is
 * its name, then "b", "n" or "s" for a boolean, a number or a string, then the value.
 */
final class HyloIntl {
  private HyloIntl() {}

  private static Map<String, Object> options(String[] list) {
    Map<String, Object> options = new HashMap<>();
    for (int i = 0; i < list.length; i += 3) {
      String value = list[i + 2];
      switch (list[i + 1]) {
        case "b": options.put(list[i], Boolean.valueOf(value)); break;
        case "n": options.put(list[i], Double.valueOf(value)); break;
        default: options.put(list[i], value);
      }
    }
    return options;
  }

  private static String[] array(List<String> list) {
    return list.toArray(new String[0]);
  }

  /** 0 is a Collator, 1 a DateTimeFormat and 2 a NumberFormat, as in Hermes' NativeType. */
  static Object make(int kind, String[] locales, String[] options) throws JSRangeErrorException {
    List<String> names = Arrays.asList(locales);
    if (kind == 0) return new Collator(names, options(options));
    if (kind == 1) return new DateTimeFormat(names, options(options));
    return new NumberFormat(names, options(options));
  }

  static String[] supported(int kind, String[] locales, String[] options)
      throws JSRangeErrorException {
    List<String> names = Arrays.asList(locales);
    if (kind == 0) return array(Collator.supportedLocalesOf(names, options(options)));
    if (kind == 1) return array(DateTimeFormat.supportedLocalesOf(names, options(options)));
    return array(NumberFormat.supportedLocalesOf(names, options(options)));
  }

  static String[] resolved(Object from) throws JSRangeErrorException {
    Map<String, Object> options = from instanceof Collator
        ? ((Collator) from).resolvedOptions()
        : from instanceof DateTimeFormat
            ? ((DateTimeFormat) from).resolvedOptions()
            : ((NumberFormat) from).resolvedOptions();
    List<String> list = new ArrayList<>();
    for (Map.Entry<String, Object> option : options.entrySet()) {
      Object value = option.getValue();
      if (value == null) continue;
      list.add(option.getKey());
      list.add(value instanceof Boolean ? "b" : value instanceof Number ? "n" : "s");
      list.add(value.toString());
    }
    return array(list);
  }

  static String format(Object with, double value) throws JSRangeErrorException {
    return with instanceof DateTimeFormat
        ? ((DateTimeFormat) with).format(value)
        : ((NumberFormat) with).format(value);
  }

  /** The type and the text of each part. */
  static String[] parts(Object with, double value) throws JSRangeErrorException {
    List<Map<String, String>> parts = with instanceof DateTimeFormat
        ? ((DateTimeFormat) with).formatToParts(value)
        : ((NumberFormat) with).formatToParts(value);
    List<String> list = new ArrayList<>();
    for (Map<String, String> part : parts) {
      list.add(part.get("type"));
      list.add(part.get("value"));
    }
    return array(list);
  }

  static double compare(Object with, String left, String right) {
    return ((Collator) with).compare(left, right);
  }

  static String[] canonical(String[] locales) throws JSRangeErrorException {
    return array(Intl.getCanonicalLocales(Arrays.asList(locales)));
  }

  static String change(boolean upper, String[] locales, String text) throws JSRangeErrorException {
    List<String> names = Arrays.asList(locales);
    return upper ? Intl.toLocaleUpperCase(names, text) : Intl.toLocaleLowerCase(names, text);
  }

  /** Android has this class since version 7. */
  static String plural(double value, String locale) {
    return PluralRules.forLocale(ULocale.forLanguageTag(locale)).select(value);
  }
}
