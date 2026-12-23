-- hylo_mlir — C-ABI shim over MLIR, consumed from Bun via bun:ffi.
-- This shared xmake target links a
-- prebuilt native toolchain (here LLVM/MLIR, discovered via llvm-config), with
-- install_name + codesign fixups so a bun:ffi host can dlopen it from any cwd.
add_rules("mode.debug", "mode.release")

-- llvm-config from the same LLVM 22.1 install inkwell links (Homebrew llvm@22).
local LLVM_CONFIG = os.getenv("HYLO_LLVM_CONFIG") or "/opt/homebrew/opt/llvm/bin/llvm-config"

local function split_ws(s)
    local t = {}
    for w in s:gmatch("%S+") do t[#t + 1] = w end
    return t
end

target("hylo_mlir")
    set_kind("shared")
    set_basename("hylo_mlir")            -- -> libhylo_mlir.dylib
    set_targetdir("$(projectdir)/build")
    set_languages("c++17")               -- matches llvm-config --cxxflags (-std=c++17)
    add_includedirs("$(projectdir)/include")
    add_files("$(projectdir)/src/*.cpp")
    -- reserve Mach-O header space so the after_build install_name_tool edits fit
    -- Without this, -add_rpath fails "load commands do not fit".
    add_shflags("-Wl,-headerpad_max_install_names", {force = true})

    on_load(function (target)
        -- os.iorun (command-string form) is the sandbox-available capture API.
        local function run(flag) return (os.iorun(LLVM_CONFIG .. " " .. flag)):trim() end
        -- compile flags from llvm-config: -std=c++17, -stdlib=libc++, -fno-exceptions,
        -- the include dir, and the __STDC_* defines. Split so each is its own token.
        for _, f in ipairs(split_ws(run("--cxxflags"))) do
            target:add("cxxflags", f, {force = true})
        end
        target:add("linkdirs", run("--libdir"))
        -- Link order matters: the C API lives in static CAPI archives whose C++
        -- deps are satisfied by the libMLIR/libLLVM shared aggregates after them.
        -- (mlirContext*/mlirModuleCreateParse -> CAPIIR; mlirRegisterAllDialects ->
        -- CAPIRegisterEverything; mlir::spirv::serialize -> libMLIR.)
        target:add("links", "MLIRCAPIIR", "MLIRCAPIRegisterEverything", "MLIR", "LLVM")
        for _, f in ipairs(split_ws(run("--ldflags"))) do
            target:add("ldflags", f, {force = true})
        end
        for _, tok in ipairs(split_ws(run("--system-libs"))) do
            local lib = tok:gsub("^%-l", "")
            if #lib > 0 then target:add("syslinks", lib) end
        end
    end)

    after_build(function (target)
        local out = target:targetfile()
        local llvmlib = (os.iorun(LLVM_CONFIG .. " --libdir")):trim()
        -- @rpath id for ourselves; libMLIR/libLLVM are referenced by absolute install
        -- name so they resolve when bun:ffi dlopens us; add the rpath too for safety.
        os.vrunv("install_name_tool", {"-id", "@rpath/libhylo_mlir.dylib", out})
        os.vrunv("install_name_tool", {"-add_rpath", llvmlib, out})
        os.vrunv("codesign", {"--force", "--sign", "-", out})
        print("built " .. out)
    end)
