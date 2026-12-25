// The short forms of numbers, such as 1.2M. Foundation has them only for Swift.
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
