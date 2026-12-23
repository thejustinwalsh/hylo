//! HyloValue encodes tagged dynamic values and numbers in one f64.
//! Keep the mask and payload layout aligned with compiler/src/inkwell_backend.rs.
//!
//! HyloValue = a NaN-boxed f64.
//!   - A finite double (or +/-Inf) is a number, verbatim. number↔HyloValue is a NOP.
//!   - Non-number values occupy quiet-NaN payload space:
//!       bits 63..48: 0xFFF8..FFFF (quiet NaN exponent + fraction high bit)
//!       bits 50..48: 3-bit type tag
//!       bits 47..0:  48-bit payload (pointer or immediate)
//!
//! Tag values (3 bits, bits 50..48 of the quiet-NaN pattern):
//!   0b000  Object   — payload = substrate heap pointer (lower 48 bits)
//!   0b001  String   — payload = intern ID (lower 48 bits)
//!   0b010  Array    — payload = substrate heap pointer
//!   0b011  Function — payload = substrate heap pointer
//!   0b100  Bool     — payload = 0 (false) or 1 (true)
//!   0b101  Null     — payload = 0
//!   0b110  Undefined — payload = 0
//!   0b111  Reserved
//!
//! NativeHandle (arena pointer-as-f64) is NOT a HyloValue. Arena handles are
//! stored as f64 via uitofp/ptrtoint in the static path; they do not carry a
//! NaN-box tag. box_ref/unbox_ref (below) are the explicit bitcast-based
//! conversions at the dynamic boundary.

const std = @import("std");

/// The canonical quiet-NaN bit pattern (exponent all-1, fraction high bit set,
/// sign clear). Any finite or infinite f64 has a different exponent pattern.
const NAN_BITS: u64 = 0x7FF8_0000_0000_0000;

/// Mask for quiet-NaN: the top 13 bits (sign=1, exponent=all-1, qNaN bit).
/// A value is a NaN-boxed tag if (bits & NAN_MASK) == NAN_TAG.
const NAN_MASK: u64 = 0xFFF8_0000_0000_0000;
const NAN_TAG: u64 = 0xFFF8_0000_0000_0000;

/// 3-bit tag position and mask within the NaN payload.
const TAG_SHIFT: u6 = 48;
const TAG_MASK: u64 = 0x7; // 3 bits

/// Tag values.
const TAG_OBJECT: u64 = 0b000;
const TAG_STRING: u64 = 0b001;
const TAG_ARRAY: u64 = 0b010;
const TAG_FUNCTION: u64 = 0b011;
const TAG_BOOL: u64 = 0b100;
const TAG_NULL: u64 = 0b101;
const TAG_UNDEFINED: u64 = 0b110;

/// 48-bit payload mask.
const PAYLOAD_MASK: u64 = 0x0000_FFFF_FFFF_FFFF;

/// A NaN-boxed tagged dynamic value.
/// In the static fast path, numbers flow as raw f64 — this type is only used
/// in the dynamic substrate.
pub const HyloValue = f64;

/// Numbers include infinities and the canonical positive quiet NaN.
pub fn is_number(val: HyloValue) bool {
    const bits: u64 = @bitCast(val);
    return (bits & NAN_MASK) != NAN_TAG;
}

/// Returns true if the value carries a NaN-box tag (object, string, array, etc.).
pub fn is_tagged(val: HyloValue) bool {
    const bits: u64 = @bitCast(val);
    return (bits & NAN_MASK) == NAN_TAG;
}

fn get_tag(val: HyloValue) u64 {
    const bits: u64 = @bitCast(val);
    return (bits >> TAG_SHIFT) & TAG_MASK;
}

fn get_payload(val: HyloValue) u64 {
    const bits: u64 = @bitCast(val);
    return bits & PAYLOAD_MASK;
}

pub fn is_object(val: HyloValue) bool {
    return is_tagged(val) and get_tag(val) == TAG_OBJECT;
}

pub fn is_string(val: HyloValue) bool {
    return is_tagged(val) and get_tag(val) == TAG_STRING;
}

pub fn is_array(val: HyloValue) bool {
    return is_tagged(val) and get_tag(val) == TAG_ARRAY;
}

pub fn is_function(val: HyloValue) bool {
    return is_tagged(val) and get_tag(val) == TAG_FUNCTION;
}

pub fn is_bool(val: HyloValue) bool {
    return is_tagged(val) and get_tag(val) == TAG_BOOL;
}

pub fn is_null(val: HyloValue) bool {
    return is_tagged(val) and get_tag(val) == TAG_NULL;
}

pub fn is_undefined(val: HyloValue) bool {
    return is_tagged(val) and get_tag(val) == TAG_UNDEFINED;
}

pub export fn hylo_is_undefined(val: HyloValue) f64 {
    return if (is_undefined(val)) 1.0 else 0.0;
}

/// True when the value is a NaN-boxed array reference. Exposed so a guard can
/// establish at run time what a declaration cannot always prove, which is what
/// lets an array operation specialize under SBBV instead of demanding a static
/// type.
pub export fn hylo_is_array(val: HyloValue) f64 {
    return if (is_array(val)) 1.0 else 0.0;
}

/// Strict equality (`===`) over HyloValue operands.
/// - Number-like values compare numerically (positive/negative zero are equal).
/// - Tagged values compare by raw bit identity, including tag and payload.
/// - Number and tagged comparisons are always false.
pub export fn hylo_strict_eq(left: HyloValue, right: HyloValue) f64 {
    const left_bits: u64 = @bitCast(left);
    const right_bits: u64 = @bitCast(right);
    const left_is_tagged = (left_bits & NAN_MASK) == NAN_TAG;
    const right_is_tagged = (right_bits & NAN_MASK) == NAN_TAG;

    if (!left_is_tagged and !right_is_tagged) {
        return if (left == right) 1.0 else 0.0;
    }
    if (left_is_tagged != right_is_tagged) {
        return 0.0;
    }

    return if (left_bits == right_bits) 1.0 else 0.0;
}

/// Strict inequality (`!==`) is logical negation of strict equality.
pub export fn hylo_strict_ne(left: HyloValue, right: HyloValue) f64 {
    return if (hylo_strict_eq(left, right) == 0.0) 1.0 else 0.0;
}

/// ECMAScript SameValue over HyloValue operands.
///
/// This is deliberately distinct from strict equality: SameValue considers
/// NaN equal to itself and distinguishes +0 from -0. Tagged primitives and
/// heap references compare by their exact tag/payload identity, which gives
/// ordinary object identity without sending a tagged value through a static
/// numeric or handle lane.
pub export fn hylo_same_value(left: HyloValue, right: HyloValue) f64 {
    const left_bits: u64 = @bitCast(left);
    const right_bits: u64 = @bitCast(right);
    const left_is_tagged = (left_bits & NAN_MASK) == NAN_TAG;
    const right_is_tagged = (right_bits & NAN_MASK) == NAN_TAG;

    if (!left_is_tagged and !right_is_tagged) {
        if (std.math.isNan(left) and std.math.isNan(right)) return 1.0;
        if (left == 0.0 and right == 0.0) {
            return if (left_bits == right_bits) 1.0 else 0.0;
        }
        return if (left == right) 1.0 else 0.0;
    }
    if (left_is_tagged != right_is_tagged) return 0.0;
    return if (left_bits == right_bits) 1.0 else 0.0;
}

/// box_num: NOP. A finite double IS a HyloValue number. This is the identity
/// conversion at the static→dynamic boundary for number values.
pub fn box_num(n: f64) HyloValue {
    return n;
}

/// unbox_num: returns the raw f64. Only valid when is_number(val) is true.
/// Calling on a tagged value yields a NaN-bit double — the caller must guard.
pub fn unbox_num(val: HyloValue) f64 {
    return val;
}

/// box_ref: encode a native pointer (from a NativeHandle/arena pointer) into a
/// HyloValue with the given tag. This is a BITCAST-based lossless conversion
/// (not uitofp/fptoui, which is lossy above 2^53 and corrupts NaN bits).
/// Used ONLY at the static→dynamic boundary (Stage 1+).
pub fn box_ref(ptr: u64, tag: u64) HyloValue {
    const payload = ptr & PAYLOAD_MASK;
    const bits: u64 = NAN_TAG | (tag << TAG_SHIFT) | payload;
    return @bitCast(bits);
}

/// unbox_ref: recover the raw pointer bits from a tagged HyloValue.
/// Lossless: the 48-bit payload is exactly the lower 48 bits of the original pointer.
/// (On AArch64/x86-64, virtual addresses fit in 48 bits for current hardware.)
/// Used ONLY at the static→dynamic boundary (Stage 1+).
pub fn unbox_ref(val: HyloValue) u64 {
    const bits: u64 = @bitCast(val);
    return bits & PAYLOAD_MASK;
}

// Round-trip property: box_num/unbox_num is identity for any finite double.
// box_ref/unbox_ref is lossless for any pointer that fits in 48 bits.
test "box_num/unbox_num is identity for a number" {
    const x: f64 = 42.5;
    try std.testing.expectEqual(x, unbox_num(box_num(x)));
    try std.testing.expect(is_number(box_num(x)));
}

test "box_ref/unbox_ref is lossless for a 48-bit pointer" {
    const ptr: u64 = 0x0000_7FFF_DEAD_BEEF;
    const val = box_ref(ptr, TAG_OBJECT);
    try std.testing.expect(is_tagged(val));
    try std.testing.expect(is_object(val));
    try std.testing.expectEqual(ptr, unbox_ref(val));
}

test "is_number rejects tagged values" {
    const obj = box_ref(0x1234, TAG_OBJECT);
    try std.testing.expect(!is_number(obj));
    try std.testing.expect(is_tagged(obj));
}

test "tagged value round-trips for all tag kinds" {
    const ptr: u64 = 0x0000_1234_5678_9ABC;
    try std.testing.expect(is_object(box_ref(ptr, TAG_OBJECT)));
    try std.testing.expect(is_string(box_ref(ptr, TAG_STRING)));
    try std.testing.expect(is_array(box_ref(ptr, TAG_ARRAY)));
    try std.testing.expect(is_function(box_ref(ptr, TAG_FUNCTION)));
    try std.testing.expect(is_bool(box_ref(ptr, TAG_BOOL)));
    try std.testing.expect(is_null(box_ref(ptr, TAG_NULL)));
    try std.testing.expect(is_undefined(box_ref(ptr, TAG_UNDEFINED)));
}

test "hylo strict equality compares numbers numerically" {
    try std.testing.expectEqual(@as(f64, 1.0), hylo_strict_eq(1.0, 1.0));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_strict_eq(1.0, 2.0));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_strict_ne(1.0, 1.0));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_strict_ne(1.0, 2.0));
}

test "hylo strict equality treats NaN as not equal to itself" {
    const nan: f64 = @as(f64, std.math.nan(f64));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_strict_eq(nan, nan));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_strict_ne(nan, nan));
}

test "hylo strict equality treats tagged values by tag/payload identity" {
    const false_box = box_ref(0, TAG_BOOL);
    const other_false = box_ref(0, TAG_BOOL);
    const true_box = box_ref(1, TAG_BOOL);
    const null_box = box_ref(0, TAG_NULL);
    const undefined_box = box_ref(0, TAG_UNDEFINED);
    const object_one = box_ref(0x1234, TAG_OBJECT);
    const object_two = box_ref(0x1234, TAG_OBJECT);
    const object_other = box_ref(0x1235, TAG_OBJECT);

    try std.testing.expectEqual(@as(f64, 1.0), hylo_strict_eq(false_box, other_false));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_strict_eq(false_box, true_box));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_strict_eq(object_one, object_two));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_strict_eq(object_one, object_other));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_strict_eq(null_box, undefined_box));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_strict_eq(0.0, false_box));
}

test "hylo_is_undefined detects only the undefined tag" {
    const undefined_box = box_ref(0, TAG_UNDEFINED);
    const null_box = box_ref(0, TAG_NULL);
    const false_box = box_ref(0, TAG_BOOL);
    try std.testing.expectEqual(@as(f64, 1.0), hylo_is_undefined(undefined_box));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_is_undefined(null_box));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_is_undefined(false_box));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_is_undefined(0.0));
}

test "hylo strict inequality is complement of strict equality" {
    const num_left = 5.0;
    const num_right = 6.0;
    try std.testing.expectEqual(@as(f64, 1.0), hylo_strict_ne(num_left, num_right));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_strict_ne(num_left, num_left));
}

test "hylo SameValue treats NaN as equal and distinguishes signed zero" {
    const nan: f64 = @as(f64, std.math.nan(f64));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_same_value(nan, nan));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_same_value(0.0, -0.0));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_same_value(-0.0, -0.0));
}

test "hylo SameValue preserves tagged identity" {
    const object = box_ref(0x1234, TAG_OBJECT);
    const other_object = box_ref(0x1235, TAG_OBJECT);
    const undefined_box = box_ref(0, TAG_UNDEFINED);
    try std.testing.expectEqual(@as(f64, 1.0), hylo_same_value(object, object));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_same_value(object, other_object));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_same_value(object, undefined_box));
}
