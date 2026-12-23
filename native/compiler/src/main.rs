use std::{env, fs, process};

use hylo_p2_compiler::{
    NativeCodegenOptions, compile_and_run_inkwell_ir_with_options,
    compile_and_run_native_exec, compile_inkwell_ir_with_options, emit_llvm_ir_text, inkwell_backend_summary,
    inkwell_codegen_summary, inkwell_layout_summary, lower_native_exec_to_ir,
    lower_p1_executable_to_ir, lower_p2_facts, parse_angle_surface_json, parse_closed_graph_json,
    parse_host_abi_json, parse_host_call_trace_json, parse_native_exec_json,
    parse_p1_executable_json, parse_p2_facts_json, parse_runtime_preset_json,
    parse_runtime_subset_requirements_json, validate_angle_surface, validate_closed_graph,
    validate_host_abi, validate_host_call_trace, validate_native_exec, validate_p1_executable,
    validate_runtime_preset, validate_runtime_subset_requirements,
};

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.as_slice() {
        [] => {
            println!("{}", hylo_p2_compiler::spike_contract_summary());
        }
        [path] => run_facts(path),
        [mode, path] if mode == "angle-surface" => run_angle_surface(path),
        [mode, path] if mode == "host-call-trace" => run_host_call_trace(path),
        [mode, path] if mode == "host-abi" => run_host_abi(path),
        [mode, path] if mode == "ir" => run_ir(path),
        [mode, path] if mode == "inkwell" => run_inkwell(path),
        [mode, path] if mode == "inkwell-ir" => run_inkwell_ir(path),
        [mode, path, out_dir, rest @ ..] if mode == "inkwell-run" => {
            run_inkwell_run(path, out_dir, rest)
        }
        [mode, path] if mode == "p1-ir" => run_p1_ir(path),
        [mode, path] if mode == "p1-inkwell-ir" => run_p1_inkwell_ir(path),
        [mode, path, out_dir, rest @ ..] if mode == "p1-inkwell-build" => {
            let ir = read_p1_executable_ir(path);
            let options = parse_native_codegen_options(rest);
            match compile_inkwell_ir_with_options(&ir, out_dir.as_ref(), &options) {
                Ok(result) => println!("{}", result.binary_path.display()),
                Err(error) => {
                    eprintln!("{error}");
                    process::exit(1);
                }
            }
        }
        [mode, path, out_dir, rest @ ..] if mode == "p1-inkwell-run" => {
            run_p1_inkwell_run(path, out_dir, rest)
        }
        [mode, path, out_dir, rest @ ..] if mode == "compile-run" => {
            run_compile_run(path, out_dir, rest)
        }
        [mode, path, out_dir, rest @ ..] if mode == "c-diagnostic-run" => {
            run_c_diagnostic_run(path, out_dir, rest)
        }
        [mode, path] if mode == "runtime-subset" => run_runtime_subset_requirements(path),
        [mode, graph_path, manifest_path] if mode == "graph" => {
            run_graph(graph_path, manifest_path)
        }
        [mode, preset_path, manifest_path] if mode == "preset" => {
            run_preset(preset_path, manifest_path)
        }
        _ => {
            eprintln!(
                "usage: hylo-p2 [p2-facts.json] | angle-surface <surface.json> | host-call-trace <trace.json> | runtime-subset <requirements.json> | host-abi <manifest.json> | ir <native-exec.json> | inkwell <native-exec.json> | inkwell-ir <native-exec.json> | inkwell-run <native-exec.json> <out-dir> [--native-target <triple>] [--native-cpu <cpu|native|generic>] [--native-features <features>] [--native-diagnostics <on|off>] | p1-ir <p1-executable.json> | p1-inkwell-build <p1-executable.json> <out-dir> | p1-inkwell-run <p1-executable.json> <out-dir> [--native-target <triple>] [--native-cpu <cpu|native|generic>] [--native-features <features>] [--native-diagnostics <on|off>] | compile-run <native-exec.json> <out-dir> [--native-target <triple>] [--native-cpu <cpu|native|generic>] [--native-features <features>] [--native-diagnostics <on|off>] | c-diagnostic-run <native-exec.json> <out-dir> [--native-target <triple>] [--native-cpu <cpu|native|generic>] [--native-features <features>] [--native-diagnostics <on|off>] | graph <closed-graph.json> <manifest.json> | preset <preset.json> <manifest.json>"
            );
            process::exit(2);
        }
    }
}

fn run_facts(path: &str) {
    let input = read(path);
    let facts = match parse_p2_facts_json(&input) {
        Ok(facts) => facts,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    let plan = match lower_p2_facts(&facts) {
        Ok(plan) => plan,
        Err(errors) => {
            for error in errors {
                eprintln!("{error}");
            }
            process::exit(1);
        }
    };
    println!("{}", plan.summary());
}

fn run_angle_surface(path: &str) {
    let input = read(path);
    let surface = match parse_angle_surface_json(&input) {
        Ok(surface) => surface,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_angle_surface(&surface) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    println!("{}", surface.summary());
}

fn run_host_call_trace(path: &str) {
    let input = read(path);
    let trace = match parse_host_call_trace_json(&input) {
        Ok(trace) => trace,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_host_call_trace(&trace) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    println!("{}", trace.summary());
}

fn run_host_abi(path: &str) {
    let input = read(path);
    let manifest = match parse_host_abi_json(&input) {
        Ok(manifest) => manifest,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_host_abi(&manifest) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    println!("{}", manifest.summary());
}

fn run_compile_run(path: &str, out_dir: &str, args: &[String]) {
    let input = read(path);
    let fixture = match parse_native_exec_json(&input) {
        Ok(fixture) => fixture,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_native_exec(&fixture) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    let ir = match lower_native_exec_to_ir(&fixture) {
        Ok(ir) => ir,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    let options = parse_native_codegen_options(args);
    let result = match compile_and_run_inkwell_ir_with_options(&ir, out_dir.as_ref(), &options) {
        Ok(result) => result,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    println!("{}", fixture.summary(result.result));
}

fn run_c_diagnostic_run(path: &str, out_dir: &str, args: &[String]) {
    let input = read(path);
    let _options = parse_native_codegen_options(args);
    let fixture = match parse_native_exec_json(&input) {
        Ok(fixture) => fixture,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_native_exec(&fixture) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    let result = match compile_and_run_native_exec(&fixture, out_dir.as_ref()) {
        Ok(result) => result,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    println!("{}", fixture.summary(result.result));
}

fn run_ir(path: &str) {
    let input = read(path);
    let fixture = match parse_native_exec_json(&input) {
        Ok(fixture) => fixture,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_native_exec(&fixture) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    let ir = match lower_native_exec_to_ir(&fixture) {
        Ok(ir) => ir,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    println!("{}", ir.summary());
}

fn run_inkwell(path: &str) {
    let ir = read_native_exec_ir(path);
    match inkwell_backend_summary(&ir) {
        Ok(summary) => println!("{summary}"),
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    }
}

fn run_inkwell_ir(path: &str) {
    let ir = read_native_exec_ir(path);
    match emit_llvm_ir_text(&ir) {
        Ok(output) => print!("{output}"),
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    }
}

fn run_inkwell_run(path: &str, out_dir: &str, args: &[String]) {
    let ir = read_native_exec_ir(path);
    let options = parse_native_codegen_options(args);
    match compile_and_run_inkwell_ir_with_options(&ir, out_dir.as_ref(), &options) {
        Ok(result) => {
            println!(
                "inkwell-run schema={} fixture={} result={} expected={}",
                ir.schema_version, ir.name, result.result, ir.expected,
            );
            print_codegen_summary(&options);
            println!("native-runtime {}", result.native_runtime_summary);
            print_native_diagnostics(&result.stdout);
        }
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    }
}

fn run_p1_ir(path: &str) {
    let ir = read_p1_executable_ir(path);
    println!("{}", ir.summary());
}

fn run_p1_inkwell_ir(path: &str) {
    let ir = read_p1_executable_ir(path);
    match emit_llvm_ir_text(&ir) {
        Ok(output) => print!("{output}"),
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    }
}

fn run_p1_inkwell_run(path: &str, out_dir: &str, args: &[String]) {
    let ir = read_p1_executable_ir(path);
    let options = parse_native_codegen_options(args);
    match compile_and_run_inkwell_ir_with_options(&ir, out_dir.as_ref(), &options) {
        Ok(result) => {
            println!(
                "p1-inkwell-run schema={} fixture={} result={} expected={}",
                ir.schema_version, ir.name, result.result, ir.expected,
            );
            print_codegen_summary(&options);
            print_native_diagnostics(&result.stdout);
            println!("{}", inkwell_layout_summary(&ir));
        }
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    }
}

fn parse_native_codegen_options(args: &[String]) -> NativeCodegenOptions {
    let mut options = NativeCodegenOptions::default();
    let mut index = 0;
    while index < args.len() {
        let flag = args[index].as_str();
        let value = args.get(index + 1).cloned().unwrap_or_else(|| {
            eprintln!("{flag} requires a value");
            process::exit(2);
        });
        match flag {
            "--native-target" => options.target = Some(value),
            "--native-cpu" => options.cpu = Some(value),
            "--native-features" => options.features = Some(value),
            "--native-diagnostics" => match value.as_str() {
                "on" => options.diagnostics = true,
                "off" => options.diagnostics = false,
                _ => {
                    eprintln!("--native-diagnostics requires on or off");
                    process::exit(2);
                }
            },
            _ => {
                eprintln!("unsupported native codegen option `{flag}`");
                process::exit(2);
            }
        }
        index += 2;
    }
    options
}

fn print_codegen_summary(options: &NativeCodegenOptions) {
    match inkwell_codegen_summary(options) {
        Ok(summary) => println!("{summary}"),
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    }
}

fn print_native_diagnostics(stdout: &str) {
    for line in stdout.lines().skip(1) {
        let trimmed = line.trim();
        if !trimmed.is_empty() {
            println!("{trimmed}");
        }
    }
}

fn run_graph(graph_path: &str, manifest_path: &str) {
    let manifest_input = read(manifest_path);
    let manifest = match parse_host_abi_json(&manifest_input) {
        Ok(manifest) => manifest,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_host_abi(&manifest) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }

    let graph_input = read(graph_path);
    let graph = match parse_closed_graph_json(&graph_input) {
        Ok(graph) => graph,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_closed_graph(&graph) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    println!(
        "{} host_features={}",
        graph.summary(),
        manifest.features.len()
    );
}

fn run_preset(preset_path: &str, manifest_path: &str) {
    let manifest_input = read(manifest_path);
    let manifest = match parse_host_abi_json(&manifest_input) {
        Ok(manifest) => manifest,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_host_abi(&manifest) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }

    let preset_input = read(preset_path);
    let report = match parse_runtime_preset_json(&preset_input) {
        Ok(report) => report,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_runtime_preset(&report) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    println!(
        "{} host_features={}",
        report.summary(),
        manifest.features.len()
    );
}

fn run_runtime_subset_requirements(path: &str) {
    let input = read(path);
    let report = match parse_runtime_subset_requirements_json(&input) {
        Ok(report) => report,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_runtime_subset_requirements(&report) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    println!("{}", report.summary());
}

fn read_native_exec_ir(path: &str) -> hylo_p2_compiler::P2ExecutableIr {
    let input = read(path);
    let fixture = match parse_native_exec_json(&input) {
        Ok(fixture) => fixture,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_native_exec(&fixture) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    match lower_native_exec_to_ir(&fixture) {
        Ok(ir) => ir,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    }
}

fn read_p1_executable_ir(path: &str) -> hylo_p2_compiler::P2ExecutableIr {
    let input = read(path);
    let export = match parse_p1_executable_json(&input) {
        Ok(export) => export,
        Err(error) => {
            eprintln!("{error}");
            process::exit(1);
        }
    };
    if let Err(errors) = validate_p1_executable(&export) {
        for error in errors {
            eprintln!("{error}");
        }
        process::exit(1);
    }
    lower_p1_executable_to_ir(&export)
}

fn read(path: &str) -> String {
    match fs::read_to_string(path) {
        Ok(input) => input,
        Err(error) => {
            eprintln!("failed to read `{path}`: {error}");
            process::exit(1);
        }
    }
}
