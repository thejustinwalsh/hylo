// The short forms of numbers, such as 1.2M, which Foundation has only for Swift, and the plural
// categories of numbers.
import Foundation

/// `most` is negative for the usual digits, and `digits` is 0 without a limit of significant ones.
@_cdecl("hylo_compact_number")
public func hyloCompactNumber(
  _ value: Double, _ locale: UnsafePointer<CChar>, _ least: Int32, _ most: Int32, _ digits: Int32
) -> UnsafeMutablePointer<CChar>? {
  let locale = Locale(identifier: String(cString: locale))
  var style = FloatingPointFormatStyle<Double>(locale: locale).notation(.compactName)
  if digits > 0 {
    style = style.precision(.significantDigits(1...Int(digits)))
  } else if most >= 0 {
    style = style.precision(.fractionLength(Int(min(least, most))...Int(most)))
  }
  return strdup(style.format(value))
}

/// Foundation chooses among the texts of a bundle by its plural rules, and has no function for the
/// rules alone. So a bundle of our own has the names of the categories as its texts.
private let pluralFormat: String? = {
  var rule = ["NSStringFormatSpecTypeKey": "NSStringPluralRuleType", "NSStringFormatValueTypeKey": "f"]
  for name in ["zero", "one", "two", "few", "many", "other"] { rule[name] = name }
  let texts: NSDictionary = ["n": ["NSStringLocalizedFormatKey": "%#@n@", "n": rule] as [String: Any]]
  let bundle = FileManager.default.temporaryDirectory.appendingPathComponent("hylo-\(getpid()).bundle")
  let folder = bundle.appendingPathComponent("en.lproj")
  // The bundle is read once, here.
  defer { try? FileManager.default.removeItem(at: bundle) }
  try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  guard texts.write(to: folder.appendingPathComponent("Localizable.stringsdict"), atomically: true) else {
    return nil
  }
  let format = Bundle(url: bundle)?.localizedString(forKey: "n", value: "", table: nil)
  return format == "" ? nil : format
}()

@_cdecl("hylo_plural")
public func hyloPlural(_ value: Double, _ locale: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
  guard let format = pluralFormat else { return nil }
  return strdup(String(format: format, locale: Locale(identifier: String(cString: locale)), value))
}
