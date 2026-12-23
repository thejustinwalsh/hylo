const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{
        .preferred_optimize_mode = .ReleaseFast,
    });

    const runtime_module = b.createModule(.{
        .root_source_file = b.path("src/hylo_host.zig"),
        .target = target,
        .optimize = optimize,
    });

    const runtime_lib = b.addLibrary(.{
        .name = "hylo_runtime",
        .root_module = runtime_module,
        .linkage = .static,
    });
    b.installArtifact(runtime_lib);

    const runtime_tests = b.addTest(.{
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/hylo_host.zig"),
            .target = target,
            .optimize = optimize,
        }),
    });
    const run_runtime_tests = b.addRunArtifact(runtime_tests);

    const test_step = b.step("test", "Run Hylo Zig runtime tests");
    test_step.dependOn(&run_runtime_tests.step);
}
