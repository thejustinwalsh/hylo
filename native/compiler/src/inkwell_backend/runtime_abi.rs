use inkwell::AddressSpace;
use inkwell::context::Context;
use inkwell::module::Module;
use inkwell::values::FunctionValue;

pub(super) fn declare_dyn_closure_reset_all<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module
        .get_function("hylo_dyn_closure_reset_all")
        .unwrap_or_else(|| {
            module.add_function(
                "hylo_dyn_closure_reset_all",
                context.void_type().fn_type(&[], false),
                None,
            )
        })
}

pub(super) fn declare_dyn_function_create<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module
        .get_function("hylo_dyn_function_create")
        .unwrap_or_else(|| {
            module.add_function(
                "hylo_dyn_function_create",
                context.f64_type().fn_type(
                    &[context.i64_type().into(), context.i64_type().into()],
                    false,
                ),
                None,
            )
        })
}

pub(super) fn declare_dyn_cell_create<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module
        .get_function("hylo_dyn_cell_create")
        .unwrap_or_else(|| {
            module.add_function(
                "hylo_dyn_cell_create",
                context
                    .i64_type()
                    .fn_type(&[context.f64_type().into()], false),
                None,
            )
        })
}

pub(super) fn declare_dyn_cell_get<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module.get_function("hylo_dyn_cell_get").unwrap_or_else(|| {
        module.add_function(
            "hylo_dyn_cell_get",
            context
                .f64_type()
                .fn_type(&[context.i64_type().into()], false),
            None,
        )
    })
}

pub(super) fn declare_dyn_cell_set<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module.get_function("hylo_dyn_cell_set").unwrap_or_else(|| {
        module.add_function(
            "hylo_dyn_cell_set",
            context.void_type().fn_type(
                &[context.i64_type().into(), context.f64_type().into()],
                false,
            ),
            None,
        )
    })
}

pub(super) fn declare_dyn_env_create<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module
        .get_function("hylo_dyn_env_create")
        .unwrap_or_else(|| {
            let i64_type = context.i64_type();
            module.add_function(
                "hylo_dyn_env_create",
                i64_type.fn_type(&[i64_type.into(), i64_type.into()], false),
                None,
            )
        })
}

pub(super) fn declare_dyn_env_init_value<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module
        .get_function("hylo_dyn_env_init_value")
        .unwrap_or_else(|| {
            let i64_type = context.i64_type();
            module.add_function(
                "hylo_dyn_env_init_value",
                i64_type.fn_type(
                    &[i64_type.into(), i64_type.into(), context.f64_type().into()],
                    false,
                ),
                None,
            )
        })
}

pub(super) fn declare_dyn_env_bind_cell<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module
        .get_function("hylo_dyn_env_bind_cell")
        .unwrap_or_else(|| {
            let i64_type = context.i64_type();
            module.add_function(
                "hylo_dyn_env_bind_cell",
                context
                    .void_type()
                    .fn_type(&[i64_type.into(), i64_type.into(), i64_type.into()], false),
                None,
            )
        })
}

pub(super) fn declare_dyn_env_cell<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module.get_function("hylo_dyn_env_cell").unwrap_or_else(|| {
        let i64_type = context.i64_type();
        module.add_function(
            "hylo_dyn_env_cell",
            i64_type.fn_type(&[i64_type.into(), i64_type.into()], false),
            None,
        )
    })
}

pub(super) fn declare_dyn_closure_create<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module
        .get_function("hylo_dyn_closure_create")
        .unwrap_or_else(|| {
            let i64_type = context.i64_type();
            module.add_function(
                "hylo_dyn_closure_create",
                context
                    .f64_type()
                    .fn_type(&[i64_type.into(), i64_type.into(), i64_type.into()], false),
                None,
            )
        })
}

pub(super) fn declare_dyn_env_load<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module.get_function("hylo_dyn_env_load").unwrap_or_else(|| {
        let i64_type = context.i64_type();
        module.add_function(
            "hylo_dyn_env_load",
            context
                .f64_type()
                .fn_type(&[i64_type.into(), i64_type.into()], false),
            None,
        )
    })
}

pub(super) fn declare_dyn_env_store<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module
        .get_function("hylo_dyn_env_store")
        .unwrap_or_else(|| {
            let i64_type = context.i64_type();
            module.add_function(
                "hylo_dyn_env_store",
                context.void_type().fn_type(
                    &[i64_type.into(), i64_type.into(), context.f64_type().into()],
                    false,
                ),
                None,
            )
        })
}

pub(super) fn declare_dyn_call_fn<'ctx>(
    context: &'ctx Context,
    module: &Module<'ctx>,
) -> FunctionValue<'ctx> {
    module.get_function("hylo_dyn_call_fn").unwrap_or_else(|| {
        let i64_type = context.i64_type();
        let f64_type = context.f64_type();
        let ptr_type = context.ptr_type(AddressSpace::default());
        module.add_function(
            "hylo_dyn_call_fn",
            f64_type.fn_type(
                &[
                    i64_type.into(),
                    f64_type.into(),
                    ptr_type.into(),
                    i64_type.into(),
                    ptr_type.into(),
                    ptr_type.into(),
                ],
                false,
            ),
            None,
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_idempotent_and_exact<'ctx>(
        context: &'ctx Context,
        module: &Module<'ctx>,
        declare: for<'a> fn(&'a Context, &Module<'a>) -> FunctionValue<'a>,
        name: &str,
        expected_type: &str,
    ) {
        let first = declare(context, module);
        let second = declare(context, module);
        assert_eq!(first, second, "{name} declaration must be idempotent");
        assert_eq!(first.get_name().to_str().expect("UTF-8 symbol"), name);
        assert_eq!(
            first.get_type().print_to_string().to_string(),
            expected_type
        );
    }

    #[test]
    fn callable_runtime_declarations_are_lazy_idempotent_and_exact() {
        let context = Context::create();
        let module = context.create_module("runtime_abi_test");
        assert!(!module.print_to_string().to_string().contains("hylo_dyn_"));

        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_closure_reset_all,
            "hylo_dyn_closure_reset_all",
            "void ()",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_function_create,
            "hylo_dyn_function_create",
            "double (i64, i64)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_cell_create,
            "hylo_dyn_cell_create",
            "i64 (double)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_cell_get,
            "hylo_dyn_cell_get",
            "double (i64)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_cell_set,
            "hylo_dyn_cell_set",
            "void (i64, double)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_env_create,
            "hylo_dyn_env_create",
            "i64 (i64, i64)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_env_init_value,
            "hylo_dyn_env_init_value",
            "i64 (i64, i64, double)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_env_bind_cell,
            "hylo_dyn_env_bind_cell",
            "void (i64, i64, i64)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_env_cell,
            "hylo_dyn_env_cell",
            "i64 (i64, i64)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_closure_create,
            "hylo_dyn_closure_create",
            "double (i64, i64, i64)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_env_load,
            "hylo_dyn_env_load",
            "double (i64, i64)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_env_store,
            "hylo_dyn_env_store",
            "void (i64, i64, double)",
        );
        assert_idempotent_and_exact(
            &context,
            &module,
            declare_dyn_call_fn,
            "hylo_dyn_call_fn",
            "double (i64, double, ptr, i64, ptr, ptr)",
        );
    }
}
