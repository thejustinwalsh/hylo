// Export the actual runtime table in the manifest's JSON field spelling.
// Zig resolves constants and types. Formatting and comments carry no ABI data.
const std = @import("std");
const host = @import("host");

pub fn main() !void {
    const stdout = std.fs.File.stdout();
    for (host.required_host_calls) |call| {
        const row = try std.json.Stringify.valueAlloc(std.heap.page_allocator, .{
            .id = call.id,
            .namespace = call.namespace,
            .effectClass = call.effect_class,
            .threadAffinity = call.thread_affinity,
            .failureMode = call.failure_mode,
            .mayReenterJs = call.may_reenter_js,
            .mayTriggerGc = call.may_trigger_gc,
        }, .{});
        defer std.heap.page_allocator.free(row);
        try stdout.writeAll(row);
        try stdout.writeAll("\n");
    }
}
