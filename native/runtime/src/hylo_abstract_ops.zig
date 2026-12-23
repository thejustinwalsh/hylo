//! Central ECMAScript abstract operations for the dynamic runtime.
//!
//! These operations sit at the explicit dynamic boundary. They never appear in
//! stratum 1 lowering: proven-static property keys are folded by the frontend.

const std = @import("std");
const hylo_string_map = @import("hylo_string_map.zig");
const hylo_value = @import("hylo_value.zig");
const hylo_dyn_object = @import("hylo_dyn_object.zig");
const hylo_dyn_function = @import("hylo_dyn_function.zig");

const TAG_OBJECT: u64 = 0b000;
const TAG_STRING: u64 = 0b001;
const TAG_ARRAY: u64 = 0b010;
const TAG_FUNCTION: u64 = 0b011;
const TAG_BOOL: u64 = 0b100;
const TAG_NULL: u64 = 0b101;
const TAG_UNDEFINED: u64 = 0b110;
const TAG_SYMBOL: u64 = 0b111;
const NAN_MASK: u64 = 0xFFF8_0000_0000_0000;
const NAN_TAG: u64 = 0xFFF8_0000_0000_0000;
const TAG_SHIFT: u6 = 48;
const TAG_MASK: u64 = 0x7;
const PAYLOAD_MASK: u64 = 0x0000_FFFF_FFFF_FFFF;
const CANONICAL_NUMBER_NAN: u64 = 0x7FF8_0000_0000_0000;

fn writeUnsignedDecimal(buffer: []u8, value: u64) []const u8 {
    var n = value;
    var cursor = buffer.len;
    while (true) {
        cursor -= 1;
        buffer[cursor] = '0' + @as(u8, @intCast(n % 10));
        n /= 10;
        if (n == 0) break;
    }
    return buffer[cursor..];
}

fn appendBytes(output: []u8, cursor: *usize, bytes: []const u8) void {
    @memcpy(output[cursor.*..][0..bytes.len], bytes);
    cursor.* += bytes.len;
}

/// ECMAScript Number::toString (radix 10) for property keys.
///
/// Ryu provides the shortest round-trippable digits. ECMAScript specifies the
/// decimal versus exponential layout around those digits: use decimal notation
/// when the decimal-point position is in [-5, 21], otherwise scientific
/// notation with a lowercase `e` and an explicit positive sign.
fn numberToEcmaString(value: f64, output: []u8) []const u8 {
    if (value == 0.0) {
        output[0] = '0';
        return output[0..1];
    }
    if (std.math.isNan(value)) {
        @memcpy(output[0..3], "NaN");
        return output[0..3];
    }
    if (std.math.isInf(value)) {
        if (value < 0.0) {
            @memcpy(output[0..9], "-Infinity");
            return output[0..9];
        }
        @memcpy(output[0..8], "Infinity");
        return output[0..8];
    }

    const decimal = std.fmt.float.binaryToDecimal(
        u64,
        @bitCast(value),
        std.math.floatMantissaBits(f64),
        std.math.floatExponentBits(f64),
        false,
        &std.fmt.float.Backend64_TablesFull,
    );
    var digit_storage: [20]u8 = undefined;
    const digits = writeUnsignedDecimal(&digit_storage, decimal.mantissa);
    const decimal_point = @as(i32, @intCast(digits.len)) + decimal.exponent;
    var cursor: usize = 0;
    if (decimal.sign) {
        output[cursor] = '-';
        cursor += 1;
    }

    if (decimal_point > 0 and decimal_point <= 21) {
        const point: usize = @intCast(decimal_point);
        if (point >= digits.len) {
            appendBytes(output, &cursor, digits);
            @memset(output[cursor..][0 .. point - digits.len], '0');
            cursor += point - digits.len;
        } else {
            appendBytes(output, &cursor, digits[0..point]);
            output[cursor] = '.';
            cursor += 1;
            appendBytes(output, &cursor, digits[point..]);
        }
        return output[0..cursor];
    }

    if (decimal_point <= 0 and decimal_point > -6) {
        output[cursor] = '0';
        output[cursor + 1] = '.';
        cursor += 2;
        const zeros: usize = @intCast(-decimal_point);
        @memset(output[cursor..][0..zeros], '0');
        cursor += zeros;
        appendBytes(output, &cursor, digits);
        return output[0..cursor];
    }

    output[cursor] = digits[0];
    cursor += 1;
    if (digits.len > 1) {
        output[cursor] = '.';
        cursor += 1;
        appendBytes(output, &cursor, digits[1..]);
    }
    output[cursor] = 'e';
    cursor += 1;
    const scientific_exponent = decimal_point - 1;
    if (scientific_exponent >= 0) {
        output[cursor] = '+';
        cursor += 1;
    } else {
        output[cursor] = '-';
        cursor += 1;
    }
    var exponent_storage: [12]u8 = undefined;
    const exponent_magnitude: u64 = @intCast(if (scientific_exponent < 0)
        -scientific_exponent
    else
        scientific_exponent);
    appendBytes(output, &cursor, writeUnsignedDecimal(&exponent_storage, exponent_magnitude));
    return output[0..cursor];
}

/// ToPropertyKey for a dynamic Number value.
///
/// Number values always become strings; symbols are handled by their separate
/// identity-preserving path. The return is a TAG_STRING HyloValue and is only
/// valid in the PropertyKey lane.
pub export fn hylo_to_property_key_number(value: f64) f64 {
    var storage: [32]u8 = undefined;
    const key = numberToEcmaString(value, &storage);
    const intern_id: u64 = @intCast(hylo_string_map.hylo_str_intern(key.ptr, key.len));
    return hylo_value.box_ref(intern_id, TAG_STRING);
}

/// Box a Number for the HyloValue boundary without colliding with the
/// negative-NaN tag space. ECMAScript does not expose a Number's NaN payload or
/// sign, so every numeric NaN canonically becomes a positive quiet NaN.
pub export fn hylo_box_number(value: f64) f64 {
    return if (std.math.isNan(value)) @bitCast(CANONICAL_NUMBER_NAN) else value;
}

/// ECMAScript typeof over a canonical HyloValue.
///
/// The return value is a boxed String HyloValue. That keeps dynamic `typeof` in
/// the S3 compatibility lane; comparisons with static string literals must use
/// the HyloValue strict-equality operation instead of raw numeric tag IDs.
pub export fn hylo_typeof(value: f64) f64 {
    if (hylo_value.is_number(value)) return boxedString("number");
    if (hylo_value.is_undefined(value)) return boxedString("undefined");
    if (hylo_value.is_bool(value)) return boxedString("boolean");
    if (hylo_value.is_string(value)) return boxedString("string");
    if (hylo_value.is_function(value)) return boxedString("function");
    if (hylo_value.is_object(value) or hylo_value.is_array(value) or hylo_value.is_null(value)) {
        return boxedString("object");
    }

    const bits: u64 = @bitCast(value);
    if ((bits & NAN_MASK) == NAN_TAG and ((bits >> TAG_SHIFT) & TAG_MASK) == TAG_SYMBOL) {
        return boxedString("symbol");
    }
    @panic("hylo_typeof: unsupported HyloValue tag");
}

/// ECMAScript ToPropertyKey for primitive HyloValues.
///
/// This is the dynamic-object boundary: callers must box their primitive first,
/// and sinks receive only the canonical String-or-Symbol PropertyKey lane. The
/// object branch remains deliberately outside this unit because it needs
/// completion-aware ToPrimitive(string) plumbing; it must never be mistaken for
/// a canonical key by a dyn-object operation.
pub export fn hylo_to_property_key(value: f64) f64 {
    const bits: u64 = @bitCast(value);
    if ((bits & NAN_MASK) != NAN_TAG) return hylo_to_property_key_number(value);
    const tag = (bits >> TAG_SHIFT) & TAG_MASK;
    const payload = bits & PAYLOAD_MASK;
    return switch (tag) {
        TAG_STRING, TAG_SYMBOL => value,
        TAG_BOOL => boxedString(if (payload == 0) "false" else "true"),
        TAG_NULL => boxedString("null"),
        TAG_UNDEFINED => boxedString("undefined"),
        else => @panic("hylo_to_property_key: object ToPrimitive(string) needs completion-aware lowering"),
    };
}

fn isAsciiSpace(byte: u8) bool {
    return byte == ' ' or byte == '\t' or byte == '\n' or byte == '\r' or byte == 0x0B or byte == 0x0C;
}

fn trimAsciiSpace(bytes: []const u8) []const u8 {
    var start: usize = 0;
    var end = bytes.len;
    while (start < end and isAsciiSpace(bytes[start])) : (start += 1) {}
    while (end > start and isAsciiSpace(bytes[end - 1])) : (end -= 1) {}
    return bytes[start..end];
}

fn parseRadixInteger(bytes: []const u8, radix: u8) ?f64 {
    if (bytes.len == 0) return null;
    var value: f64 = 0.0;
    for (bytes) |byte| {
        const digit: u8 = switch (byte) {
            '0'...'9' => byte - '0',
            'a'...'f' => byte - 'a' + 10,
            'A'...'F' => byte - 'A' + 10,
            else => return null,
        };
        if (digit >= radix) return null;
        value = value * @as(f64, @floatFromInt(radix)) + @as(f64, @floatFromInt(digit));
    }
    return value;
}

/// ECMAScript ToNumber for the primitive HyloValue cases presently admitted at
/// the dynamic numeric boundary. Object, array, function and symbol values are
/// deliberately rejected until their required ToPrimitive/callability path is
/// available; they never silently cross into numeric machine operations.
fn boxedString(bytes: []const u8) f64 {
    const intern_id: u64 = @intCast(hylo_string_map.hylo_str_intern(bytes.ptr, bytes.len));
    return hylo_value.box_ref(intern_id, TAG_STRING);
}

fn isPrimitive(value: f64) bool {
    return !hylo_value.is_object(value) and !hylo_value.is_array(value) and !hylo_value.is_function(value);
}

/// Invoke a callable HyloValue with an ordinary-object receiver. Completion
/// plumbing is real at the ABI boundary; until boxed native Error objects land,
/// an unhandled completion terminates instead of becoming a numeric result.
fn callWithReceiver(
    callable: f64,
    receiver: f64,
    args: []const f64,
    status: *bool,
    payload: *f64,
) ?f64 {
    if (!hylo_value.is_function(callable)) {
        @panic("hylo_to_number: non-callable ToPrimitive method");
    }
    var call_status = false;
    var call_payload = hylo_value.box_ref(0, TAG_UNDEFINED);
    const result = hylo_dyn_function.hylo_dyn_call_fn(
        @bitCast(callable),
        receiver,
        args.ptr,
        args.len,
        &call_status,
        &call_payload,
    );
    if (call_status) {
        status.* = true;
        payload.* = call_payload;
        return null;
    }
    return result;
}

/// Ordinary ToPrimitive for an ordinary dynamic object.
///
/// `@@toPrimitive` takes precedence. Without it, ordinary objects try
/// `valueOf` then `toString`, including prototype lookup in `hylo_dyn_get`.
/// Missing Object.prototype methods use their standard ordinary outcomes:
/// valueOf returns the receiver and toString returns "[object Object]".
fn toPrimitive(value: f64, hint: []const u8, status: *bool, payload: *f64) ?f64 {
    if (!hylo_value.is_object(value)) return value;

    const symbol_to_primitive = hylo_value.box_ref(2, TAG_SYMBOL);
    const exotic = hylo_dyn_object.hylo_dyn_get_value(value, symbol_to_primitive, status, payload);
    if (!hylo_value.is_undefined(exotic)) {
        const hint_arg = [_]f64{boxedString(hint)};
        const result = callWithReceiver(exotic, value, &hint_arg, status, payload) orelse return null;
        if (!isPrimitive(result)) {
            @panic("hylo_to_number: @@toPrimitive returned an object");
        }
        return result;
    }

    const value_of = hylo_dyn_object.hylo_dyn_get_value(value, boxedString("valueOf"), status, payload);
    if (!hylo_value.is_undefined(value_of)) {
        const result = callWithReceiver(value_of, value, &.{}, status, payload) orelse return null;
        if (isPrimitive(result)) return result;
    }

    const to_string = hylo_dyn_object.hylo_dyn_get_value(value, boxedString("toString"), status, payload);
    if (!hylo_value.is_undefined(to_string)) {
        const result = callWithReceiver(to_string, value, &.{}, status, payload) orelse return null;
        if (isPrimitive(result)) return result;
    } else {
        return boxedString("[object Object]");
    }
    @panic("hylo_to_number: ordinary ToPrimitive produced no primitive");
}

fn primitiveToNumber(value: f64) f64 {
    const bits: u64 = @bitCast(value);
    if ((bits & NAN_MASK) != NAN_TAG) return value;
    const tag = (bits >> TAG_SHIFT) & TAG_MASK;
    const payload = bits & PAYLOAD_MASK;
    switch (tag) {
        TAG_BOOL => return if (payload == 0) 0.0 else 1.0,
        TAG_NULL => return 0.0,
        TAG_UNDEFINED => return std.math.nan(f64),
        TAG_STRING => {
            const raw = hylo_string_map.internedBytes(payload) orelse
                @panic("hylo_to_number: unknown interned string");
            const bytes = trimAsciiSpace(raw);
            if (bytes.len == 0) return 0.0;
            if (std.mem.eql(u8, bytes, "Infinity") or std.mem.eql(u8, bytes, "+Infinity")) {
                return std.math.inf(f64);
            }
            if (std.mem.eql(u8, bytes, "-Infinity")) return -std.math.inf(f64);
            if (bytes.len > 2 and bytes[0] == '0') {
                const radix: ?u8 = switch (bytes[1]) {
                    'x', 'X' => 16,
                    'b', 'B' => 2,
                    'o', 'O' => 8,
                    else => null,
                };
                if (radix) |base| return parseRadixInteger(bytes[2..], base) orelse std.math.nan(f64);
            }
            return std.fmt.parseFloat(f64, bytes) catch std.math.nan(f64);
        },
        TAG_SYMBOL => @panic("hylo_to_number: Cannot convert a Symbol value to a number"),
        else => @panic("hylo_to_number: unsupported tagged value"),
    }
}

/// ECMAScript ToString for the primitive results admitted by dynamic addition.
/// The caller has already applied ToPrimitive, so object/function lanes cannot
/// arrive here unchecked.
fn primitiveToString(value: f64, number_storage: []u8) []const u8 {
    const bits: u64 = @bitCast(value);
    if ((bits & NAN_MASK) != NAN_TAG) return numberToEcmaString(value, number_storage);
    const tag = (bits >> TAG_SHIFT) & TAG_MASK;
    const payload = bits & PAYLOAD_MASK;
    return switch (tag) {
        TAG_STRING => hylo_string_map.internedBytes(payload) orelse
            @panic("hylo_add: unknown interned string"),
        TAG_BOOL => if (payload == 0) "false" else "true",
        TAG_NULL => "null",
        TAG_UNDEFINED => "undefined",
        TAG_SYMBOL => @panic("hylo_add: Cannot convert a Symbol value to a string"),
        else => @panic("hylo_add: ToPrimitive did not produce a primitive"),
    };
}

fn isStringPrimitive(value: f64) bool {
    const bits: u64 = @bitCast(value);
    return (bits & NAN_MASK) == NAN_TAG and ((bits >> TAG_SHIFT) & TAG_MASK) == TAG_STRING;
}

fn primitiveStringBytes(value: f64) ?[]const u8 {
    const bits: u64 = @bitCast(value);
    if ((bits & NAN_MASK) != NAN_TAG) return null;
    const tag = (bits >> TAG_SHIFT) & TAG_MASK;
    if (tag != TAG_STRING) return null;
    const payload = bits & PAYLOAD_MASK;
    return hylo_string_map.internedBytes(payload) orelse
        @panic("hylo_relational: unknown interned string");
}

fn relationalCompare(
    left: f64,
    right: f64,
    comptime op: enum { lt, lte, gt, gte },
    status: *bool,
    payload: *f64,
) f64 {
    status.* = false;
    payload.* = hylo_value.box_ref(0, TAG_UNDEFINED);
    const left_primitive = toPrimitive(left, "number", status, payload) orelse return 0.0;
    const right_primitive = toPrimitive(right, "number", status, payload) orelse return 0.0;
    if (isStringPrimitive(left_primitive) and isStringPrimitive(right_primitive)) {
        const left_bytes = primitiveStringBytes(left_primitive).?;
        const right_bytes = primitiveStringBytes(right_primitive).?;
        const order = std.mem.order(u8, left_bytes, right_bytes);
        const result = switch (op) {
            .lt => order == .lt,
            .lte => order == .lt or order == .eq,
            .gt => order == .gt,
            .gte => order == .gt or order == .eq,
        };
        return if (result) 1.0 else 0.0;
    }

    const left_number = primitiveToNumber(left_primitive);
    const right_number = primitiveToNumber(right_primitive);
    if (std.math.isNan(left_number) or std.math.isNan(right_number)) return 0.0;
    const result = switch (op) {
        .lt => left_number < right_number,
        .lte => left_number <= right_number,
        .gt => left_number > right_number,
        .gte => left_number >= right_number,
    };
    return if (result) 1.0 else 0.0;
}

/// Central dynamic numeric boundary. A caller receives an unboxed f64 only
/// after this operation has classified the HyloValue, so raw numeric ops never
/// consume a generic property-read result directly.
pub export fn hylo_to_number(value: f64, status: *bool, payload: *f64) f64 {
    status.* = false;
    payload.* = hylo_value.box_ref(0, TAG_UNDEFINED);
    const primitive = toPrimitive(value, "number", status, payload) orelse return 0.0;
    return primitiveToNumber(primitive);
}

/// ECMAScript ToBoolean at the HyloValue control-flow boundary. This operation
/// is intentionally non-throwing: tagged objects, arrays, functions, and
/// symbols are truthy; only the primitive falsey set maps to 0. The static
/// f64 condition lane never calls it.
pub export fn hylo_to_boolean(value: f64) f64 {
    if (hylo_value.is_number(value)) {
        return if (value == 0.0 or std.math.isNan(value)) 0.0 else 1.0;
    }
    const bits: u64 = @bitCast(value);
    const tag = (bits >> TAG_SHIFT) & TAG_MASK;
    const payload = bits & PAYLOAD_MASK;
    return switch (tag) {
        TAG_BOOL => if (payload == 0) 0.0 else 1.0,
        TAG_NULL, TAG_UNDEFINED => 0.0,
        TAG_STRING => blk: {
            const bytes = hylo_string_map.internedBytes(payload) orelse
                @panic("hylo_to_boolean: unknown interned string");
            break :blk if (bytes.len == 0) 0.0 else 1.0;
        },
        TAG_SYMBOL => 1.0,
        else => 1.0,
    };
}

// Test-only completion-discarding wrappers. Accessors are exercised through the
// exported entry points directly, where the completion is inspected.
fn testDynSet(handle: u64, key: f64, value: f64) void {
    var status = false;
    var payload: f64 = 0;
    hylo_dyn_object.hylo_dyn_set(handle, key, value, &status, &payload);
}

test "ToBoolean classifies numbers and tagged primitive boundaries" {
    try std.testing.expectEqual(@as(f64, 0.0), hylo_to_boolean(0.0));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_to_boolean(-0.0));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_to_boolean(std.math.nan(f64)));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_to_boolean(-2.0));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_to_boolean(hylo_value.box_ref(0, TAG_BOOL)));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_to_boolean(hylo_value.box_ref(1, TAG_BOOL)));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_to_boolean(hylo_value.box_ref(0, TAG_NULL)));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_to_boolean(hylo_value.box_ref(0, TAG_UNDEFINED)));
}

test "ToBoolean classifies strings and reference values" {
    try std.testing.expectEqual(@as(f64, 0.0), hylo_to_boolean(boxedString("")));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_to_boolean(boxedString("0")));
    for ([_]u64{ 0b000, 0b010, 0b011, TAG_SYMBOL }) |tag| {
        try std.testing.expectEqual(@as(f64, 1.0), hylo_to_boolean(hylo_value.box_ref(7, tag)));
    }
}

/// ECMAScript Addition at the dynamic boundary.
///
/// Both operands receive ToPrimitive before deciding the operation. If either
/// result is a String, concatenate primitive ToString results; otherwise apply
/// ToNumber and add. This is deliberately one central operation: no generic
/// HyloValue can leak into Binary::Add or a native string/handle lane.
pub export fn hylo_add(left: f64, right: f64, status: *bool, payload: *f64) f64 {
    status.* = false;
    payload.* = hylo_value.box_ref(0, TAG_UNDEFINED);
    const left_primitive = toPrimitive(left, "default", status, payload) orelse return 0.0;
    const right_primitive = toPrimitive(right, "default", status, payload) orelse return 0.0;
    if (!isStringPrimitive(left_primitive) and !isStringPrimitive(right_primitive)) {
        return primitiveToNumber(left_primitive) + primitiveToNumber(right_primitive);
    }

    var left_storage: [32]u8 = undefined;
    var right_storage: [32]u8 = undefined;
    const left_bytes = primitiveToString(left_primitive, &left_storage);
    const right_bytes = primitiveToString(right_primitive, &right_storage);
    if (left_bytes.len == 0 and right_bytes.len == 0) return boxedString("");
    const merged = std.heap.page_allocator.alloc(u8, left_bytes.len + right_bytes.len) catch {
        @panic("hylo_add: string allocation failed");
    };
    defer std.heap.page_allocator.free(merged);
    @memcpy(merged[0..left_bytes.len], left_bytes);
    @memcpy(merged[left_bytes.len..], right_bytes);
    return boxedString(merged);
}

/// ECMAScript relational comparison at the dynamic boundary.
///
/// Both operands receive ToPrimitive(number). If both primitive results are
/// strings, compare lexicographically by code-unit bytes for the currently
/// admitted ASCII/UTF-8 interned strings; otherwise compare ToNumber results.
/// Generic HyloValues never reach Binary::LessThan/GreaterThan directly.
pub export fn hylo_less_than(left: f64, right: f64, status: *bool, payload: *f64) f64 {
    return relationalCompare(left, right, .lt, status, payload);
}

pub export fn hylo_less_than_eq(left: f64, right: f64, status: *bool, payload: *f64) f64 {
    return relationalCompare(left, right, .lte, status, payload);
}

pub export fn hylo_greater_than(left: f64, right: f64, status: *bool, payload: *f64) f64 {
    return relationalCompare(left, right, .gt, status, payload);
}

pub export fn hylo_greater_than_eq(left: f64, right: f64, status: *bool, payload: *f64) f64 {
    return relationalCompare(left, right, .gte, status, payload);
}

fn toNumberUnchecked(value: f64) f64 {
    var status = false;
    var payload = hylo_value.box_ref(0, TAG_UNDEFINED);
    const result = hylo_to_number(value, &status, &payload);
    std.debug.assert(!status);
    return result;
}

fn expectNumberKey(value: f64, expected: []const u8) !void {
    const actual = hylo_to_property_key_number(value);
    try std.testing.expect(hylo_value.is_string(actual));
    const expected_id = hylo_string_map.hylo_str_intern(expected.ptr, expected.len);
    try std.testing.expectEqual(@as(u64, @intCast(expected_id)), hylo_value.unbox_ref(actual));
}

fn testObjectValueOf(receiver: f64, status: *bool, payload: *f64) callconv(std.builtin.CallingConvention.c) f64 {
    status.* = false;
    payload.* = hylo_value.box_ref(0, TAG_UNDEFINED);
    return hylo_dyn_object.hylo_dyn_get_value(receiver, boxedString("n"), status, payload);
}

fn testObjectValueOfThrows(_: f64, status: *bool, payload: *f64) callconv(std.builtin.CallingConvention.c) f64 {
    status.* = true;
    payload.* = 17.0;
    return 0.0;
}

fn testDefaultHintToPrimitive(
    _: f64,
    hint: f64,
    status: *bool,
    payload: *f64,
) callconv(std.builtin.CallingConvention.c) f64 {
    status.* = false;
    payload.* = hylo_value.box_ref(0, TAG_UNDEFINED);
    const bytes = hylo_string_map.internedBytes(hylo_value.unbox_ref(hint)) orelse {
        @panic("test Default hint missing interned string");
    };
    if (!std.mem.eql(u8, bytes, "default")) @panic("Addition passed the wrong ToPrimitive hint");
    return 5.0;
}

test "ToPropertyKey Number uses ECMAScript decimal and exponent spellings" {
    try expectNumberKey(1.0, "1");
    try expectNumberKey(-0.0, "0");
    try expectNumberKey(1e-6, "0.000001");
    try expectNumberKey(1e-7, "1e-7");
    try expectNumberKey(1e20, "100000000000000000000");
    try expectNumberKey(1e21, "1e+21");
    try expectNumberKey(std.math.nan(f64), "NaN");
    try expectNumberKey(std.math.inf(f64), "Infinity");
    try expectNumberKey(-std.math.inf(f64), "-Infinity");
}

test "ToPropertyKey canonicalizes primitive HyloValues" {
    const true_key = hylo_to_property_key(hylo_value.box_ref(1, TAG_BOOL));
    try std.testing.expect(hylo_value.is_string(true_key));
    try std.testing.expectEqualStrings("true", hylo_string_map.internedBytes(hylo_value.unbox_ref(true_key)).?);
    const false_key = hylo_to_property_key(hylo_value.box_ref(0, TAG_BOOL));
    try std.testing.expectEqualStrings("false", hylo_string_map.internedBytes(hylo_value.unbox_ref(false_key)).?);
    const null_key = hylo_to_property_key(hylo_value.box_ref(0, TAG_NULL));
    try std.testing.expectEqualStrings("null", hylo_string_map.internedBytes(hylo_value.unbox_ref(null_key)).?);
    const undefined_key = hylo_to_property_key(hylo_value.box_ref(0, TAG_UNDEFINED));
    try std.testing.expectEqualStrings("undefined", hylo_string_map.internedBytes(hylo_value.unbox_ref(undefined_key)).?);
    const symbol = hylo_value.box_ref(2, TAG_SYMBOL);
    try std.testing.expectEqual(@as(u64, @bitCast(symbol)), @as(u64, @bitCast(hylo_to_property_key(symbol))));
}

test "Hylo Number boundary canonicalizes a negative NaN away from tag space" {
    const negative_nan = -std.math.nan(f64);
    const boxed = hylo_box_number(negative_nan);
    try std.testing.expect(std.math.isNan(boxed));
    try std.testing.expect(hylo_value.is_number(boxed));
    try expectNumberKey(boxed, "NaN");
}

fn expectTypeofString(value: f64, expected: []const u8) !void {
    const actual = hylo_typeof(value);
    try std.testing.expect(hylo_value.is_string(actual));
    try std.testing.expectEqualStrings(expected, hylo_string_map.internedBytes(hylo_value.unbox_ref(actual)).?);
}

test "typeof returns interned ECMAScript type strings" {
    try expectTypeofString(1.0, "number");
    try expectTypeofString(std.math.nan(f64), "number");
    try expectTypeofString(hylo_value.box_ref(7, TAG_OBJECT), "object");
    try expectTypeofString(hylo_value.box_ref(8, TAG_ARRAY), "object");
    try expectTypeofString(hylo_value.box_ref(0x1234, TAG_FUNCTION), "function");
    try expectTypeofString(hylo_value.box_ref(10, TAG_STRING), "string");
    try expectTypeofString(hylo_value.box_ref(1, TAG_BOOL), "boolean");
    try expectTypeofString(hylo_value.box_ref(0, TAG_NULL), "object");
    try expectTypeofString(hylo_value.box_ref(0, TAG_UNDEFINED), "undefined");
    try expectTypeofString(hylo_value.box_ref(2, TAG_SYMBOL), "symbol");
}

test "ToNumber converts boxed primitive dynamic values" {
    try std.testing.expectEqual(@as(f64, 7.0), toNumberUnchecked(7.0));
    try std.testing.expectEqual(@as(f64, 1.0), toNumberUnchecked(hylo_value.box_ref(1, TAG_BOOL)));
    try std.testing.expectEqual(@as(f64, 0.0), toNumberUnchecked(hylo_value.box_ref(0, TAG_NULL)));
    try std.testing.expect(std.math.isNan(toNumberUnchecked(hylo_value.box_ref(0, TAG_UNDEFINED))));
    const decimal_id = hylo_string_map.hylo_str_intern(" 42 ".ptr, " 42 ".len);
    try std.testing.expectEqual(
        @as(f64, 42.0),
        toNumberUnchecked(hylo_value.box_ref(@intCast(decimal_id), TAG_STRING)),
    );
    const hex_id = hylo_string_map.hylo_str_intern("0x2a".ptr, "0x2a".len);
    try std.testing.expectEqual(
        @as(f64, 42.0),
        toNumberUnchecked(hylo_value.box_ref(@intCast(hex_id), TAG_STRING)),
    );
}

test "ToNumber calls an ordinary object valueOf with its boxed receiver" {
    hylo_dyn_object.hylo_dyn_reset_all();
    hylo_dyn_function.hylo_dyn_closure_reset_all();
    const handle = hylo_dyn_object.hylo_dyn_obj_create();
    const receiver = hylo_value.box_ref(handle, 0);
    testDynSet(handle, boxedString("n"), 41.0);
    const callable = hylo_dyn_function.hylo_dyn_function_create(@intFromPtr(&testObjectValueOf), 0);
    testDynSet(handle, boxedString("valueOf"), callable);
    try std.testing.expectEqual(@as(f64, 41.0), toNumberUnchecked(receiver));
    hylo_dyn_object.hylo_dyn_reset_all();
    hylo_dyn_function.hylo_dyn_closure_reset_all();
}

test "ToNumber falls back to the ordinary object string result" {
    hylo_dyn_object.hylo_dyn_reset_all();
    const receiver = hylo_value.box_ref(hylo_dyn_object.hylo_dyn_obj_create(), 0);
    try std.testing.expect(std.math.isNan(toNumberUnchecked(receiver)));
    hylo_dyn_object.hylo_dyn_reset_all();
}

test "ToNumber forwards a valueOf completion without coercing it" {
    hylo_dyn_object.hylo_dyn_reset_all();
    hylo_dyn_function.hylo_dyn_closure_reset_all();
    const handle = hylo_dyn_object.hylo_dyn_obj_create();
    const receiver = hylo_value.box_ref(handle, 0);
    const callable = hylo_dyn_function.hylo_dyn_function_create(@intFromPtr(&testObjectValueOfThrows), 0);
    testDynSet(handle, boxedString("valueOf"), callable);
    var status = false;
    var payload = hylo_value.box_ref(0, TAG_UNDEFINED);
    _ = hylo_to_number(receiver, &status, &payload);
    try std.testing.expect(status);
    try std.testing.expectEqual(@as(u64, @bitCast(@as(f64, 17.0))), @as(u64, @bitCast(payload)));
    hylo_dyn_object.hylo_dyn_reset_all();
    hylo_dyn_function.hylo_dyn_closure_reset_all();
}

test "dynamic Addition applies ordinary ToPrimitive before numeric addition" {
    hylo_dyn_object.hylo_dyn_reset_all();
    hylo_dyn_function.hylo_dyn_closure_reset_all();
    const object = hylo_dyn_object.hylo_dyn_obj_create();
    const object_value = hylo_value.box_ref(object, 0b000);
    testDynSet(object, boxedString("n"), 40.0);
    const value_of = hylo_dyn_function.hylo_dyn_function_create(@intFromPtr(&testObjectValueOf), 0);
    testDynSet(object, boxedString("valueOf"), value_of);
    var status = false;
    var payload: f64 = 0.0;
    try std.testing.expectEqual(@as(f64, 42.0), hylo_add(object_value, 2.0, &status, &payload));
    try std.testing.expect(!status);
    hylo_dyn_object.hylo_dyn_reset_all();
    hylo_dyn_function.hylo_dyn_closure_reset_all();
}

test "dynamic Addition concatenates after ToPrimitive" {
    var status = false;
    var payload: f64 = 0.0;
    const result = hylo_add(boxedString("x"), 2.0, &status, &payload);
    try std.testing.expect(!status);
    try std.testing.expect(hylo_value.is_string(result));
    try std.testing.expectEqualStrings("x2", hylo_string_map.internedBytes(hylo_value.unbox_ref(result)).?);
}

test "dynamic Addition passes default hint to Symbol.toPrimitive" {
    hylo_dyn_object.hylo_dyn_reset_all();
    hylo_dyn_function.hylo_dyn_closure_reset_all();
    const object = hylo_dyn_object.hylo_dyn_obj_create();
    const object_value = hylo_value.box_ref(object, 0b000);
    const exotic = hylo_dyn_function.hylo_dyn_function_create(@intFromPtr(&testDefaultHintToPrimitive), 1);
    testDynSet(object, hylo_value.box_ref(2, TAG_SYMBOL), exotic);
    var status = false;
    var payload: f64 = 0.0;
    try std.testing.expectEqual(@as(f64, 7.0), hylo_add(object_value, 2.0, &status, &payload));
    try std.testing.expect(!status);
    hylo_dyn_object.hylo_dyn_reset_all();
    hylo_dyn_function.hylo_dyn_closure_reset_all();
}

test "dynamic relational compares strings lexicographically and numbers numerically" {
    var status = false;
    var payload = hylo_value.box_ref(0, TAG_UNDEFINED);
    try std.testing.expectEqual(@as(f64, 1.0), hylo_less_than(boxedString("a"), boxedString("b"), &status, &payload));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_less_than(boxedString("10"), boxedString("2"), &status, &payload));
    try std.testing.expectEqual(@as(f64, 0.0), hylo_less_than(boxedString("10"), 2.0, &status, &payload));
    try std.testing.expectEqual(@as(f64, 1.0), hylo_greater_than_eq(2.0, boxedString("2"), &status, &payload));
}
