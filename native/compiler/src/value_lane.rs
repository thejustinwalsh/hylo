use std::collections::HashMap;

use crate::codegen_ir::{
    P2ExecutableIr, P2IrExpr, P2IrFunction, P2IrIntrinsic, P2IrMethod, P2IrStmt,
};

/// The typed value lane for a P2 IR expression.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ValueLane {
    F64Number,
    I64Int,
    NativeHandle,
    /// The hidden pointer-sized handle for one S3 lexical environment. Only
    /// the compiler-generated closure ABI parameter may enter this lane.
    ClosureEnvironmentHandle,
    /// A shared S3 lexical binding cell. It is never interchangeable with an
    /// object/array handle or a HyloValue payload.
    CaptureCellHandle,
    /// A native arena array whose elements are canonical HyloValues.
    ///
    /// It is physically distinct only at the typed IR boundary, but that
    /// distinction prevents tagged values from entering numeric array lanes.
    HyloValueArrayHandle,
    HyloValue,
    /// A canonical ECMAScript PropertyKey: a boxed String or Symbol.
    ///
    /// It is distinct from general HyloValue so object-key sinks cannot accept
    /// raw numbers, handles, or arbitrary tagged values by accident.
    PropertyKey,
    /// A control-flow merge whose exact representation is not proven on every
    /// incoming path. It cannot be consumed by typed operations.
    Unknown,
}

/// Maps local variable names to their inferred ValueLane.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ValueLaneEnv {
    frames: Vec<HashMap<String, ValueLane>>,
}

impl ValueLaneEnv {
    pub fn new() -> Self {
        Self {
            frames: vec![HashMap::new()],
        }
    }

    fn child(&self) -> Self {
        let mut child = self.clone();
        child.frames.push(HashMap::new());
        child
    }

    pub fn insert(&mut self, name: String, lane: ValueLane) {
        self.frames
            .last_mut()
            .expect("value-lane environment always has a frame")
            .insert(name, lane);
    }

    fn assign(&mut self, name: &str, lane: ValueLane) {
        if let Some(frame) = self
            .frames
            .iter_mut()
            .rev()
            .find(|frame| frame.contains_key(name))
        {
            frame.insert(name.to_string(), lane);
        }
    }

    pub fn get(&self, name: &str) -> ValueLane {
        self.frames
            .iter()
            .rev()
            .find_map(|frame| frame.get(name).copied())
            // The structural IR validator reports undefined locals. Treat them
            // conservatively here so the lane gate never grants them numeric use.
            .unwrap_or(ValueLane::Unknown)
    }

    fn merge_visible_from(&mut self, before: &Self, left: &Self, right: &Self) {
        for (frame_index, frame) in before.frames.iter().enumerate() {
            for (name, before_lane) in frame {
                let left_lane = left.frames[frame_index]
                    .get(name)
                    .copied()
                    .unwrap_or(*before_lane);
                let right_lane = right.frames[frame_index]
                    .get(name)
                    .copied()
                    .unwrap_or(*before_lane);
                self.frames[frame_index].insert(name.clone(), join_lanes(left_lane, right_lane));
            }
        }
    }
}

fn join_lanes(left: ValueLane, right: ValueLane) -> ValueLane {
    use ValueLane::*;

    match (left, right) {
        (left, right) if left == right => left,
        (HyloValue, _) | (_, HyloValue) => HyloValue,
        (Unknown, _) | (_, Unknown) => Unknown,
        (F64Number, I64Int) | (I64Int, F64Number) => F64Number,
        _ => Unknown,
    }
}

/// Errors produced by the value-lane verifier.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ValueLaneError {
    HyloValueInNumericOp { function: String, op: String },
    HyloValueInHandleOp { function: String, op: String },
    ExpectedHyloValue { function: String, op: String },
    InvalidPropertyKey { function: String, op: String },
}

/// Infer the value lane for a single P2 IR expression.
pub fn infer_lane_for_expr(expr: &P2IrExpr, env: &ValueLaneEnv) -> ValueLane {
    match expr {
        P2IrExpr::Const(_) => ValueLane::F64Number,
        P2IrExpr::Undefined => ValueLane::F64Number,
        P2IrExpr::Tag(_) => ValueLane::F64Number,
        P2IrExpr::Local(name) => env.get(name),
        P2IrExpr::Array { .. } => ValueLane::NativeHandle,
        P2IrExpr::HyloArray { .. } | P2IrExpr::DynOwnPropertyNames { .. } => {
            ValueLane::HyloValueArrayHandle
        }
        P2IrExpr::StructArray { .. } => ValueLane::NativeHandle,
        P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. } => ValueLane::NativeHandle,
        P2IrExpr::StringMap => ValueLane::NativeHandle,
        P2IrExpr::Record { .. } => ValueLane::NativeHandle,
        P2IrExpr::StringTemplate { .. } => ValueLane::NativeHandle,
        P2IrExpr::Call { .. } => ValueLane::F64Number,
        P2IrExpr::Intrinsic { intrinsic, .. } => match intrinsic {
            P2IrIntrinsic::DynObjCreate | P2IrIntrinsic::DynObjCreateWithProto => {
                ValueLane::NativeHandle
            }
            // Property-key producers are canonical boxed strings or symbols.
            P2IrIntrinsic::DynOwnKeysGet
            | P2IrIntrinsic::DynBoxTag
            | P2IrIntrinsic::DynToPropertyKey
            | P2IrIntrinsic::DynToPropertyKeyNumber
            | P2IrIntrinsic::DynBoxSymbolIterator
            | P2IrIntrinsic::DynBoxSymbolToPrimitive
            | P2IrIntrinsic::DynBoxStaticSymbol => ValueLane::PropertyKey,
            // DynBox* intrinsics NaN-box dynamic primitive payloads.
            P2IrIntrinsic::DynBoxObject
            | P2IrIntrinsic::DynBoxArray
            | P2IrIntrinsic::DynBoxNumber
            | P2IrIntrinsic::DynBoxBool
            | P2IrIntrinsic::DynBoxNull
            | P2IrIntrinsic::DynBoxUndefined => ValueLane::HyloValue,
            // Property reads preserve their generic HyloValue representation.
            // An absent property is boxed undefined, and stored values may be
            // any ECMAScript value, so raw f64 use requires an explicit abstract
            // operation or unbox guard.
            P2IrIntrinsic::DynGet
            | P2IrIntrinsic::DynSlotGet
            | P2IrIntrinsic::DynGetValue
            | P2IrIntrinsic::DynPrivateGet
            | P2IrIntrinsic::DynGetOwnPropertyDescriptorValue
            | P2IrIntrinsic::DynGetOwnPropertyDescriptor => ValueLane::HyloValue,
            P2IrIntrinsic::DynToNumber => ValueLane::F64Number,
            P2IrIntrinsic::DynToBoolean => ValueLane::F64Number,
            P2IrIntrinsic::DynTypeof => ValueLane::HyloValue,
            P2IrIntrinsic::DynAdd => ValueLane::HyloValue,
            P2IrIntrinsic::DynAssumeHylo => ValueLane::HyloValue,
            P2IrIntrinsic::DynUnboxObject | P2IrIntrinsic::DynUnboxArray => ValueLane::NativeHandle,
            // The guarded unwrap answers a handle, exactly as the unchecked
            // unbox does -- it only establishes the object fact first.
            P2IrIntrinsic::DynReceiverHandle => ValueLane::NativeHandle,
            P2IrIntrinsic::DynIsUndefined => ValueLane::F64Number,
            P2IrIntrinsic::DynLessThan
            | P2IrIntrinsic::DynLessThanEq
            | P2IrIntrinsic::DynGreaterThan
            | P2IrIntrinsic::DynGreaterThanEq
            | P2IrIntrinsic::DynStrictEq
            | P2IrIntrinsic::DynStrictNe
            | P2IrIntrinsic::DynSameValue => ValueLane::F64Number,
            // DynCallFn returns the f64 result of the called function (number ABI).
            P2IrIntrinsic::DynCallFn => ValueLane::F64Number,
            P2IrIntrinsic::DynCallHylo => ValueLane::HyloValue,
            // A method call returns whatever the callee returns, as a HyloValue.
            P2IrIntrinsic::DynCallMethod | P2IrIntrinsic::DynInvoke => ValueLane::HyloValue,
            P2IrIntrinsic::DynCellCreate | P2IrIntrinsic::DynEnvCell => {
                ValueLane::CaptureCellHandle
            }
            P2IrIntrinsic::DynCellGet | P2IrIntrinsic::DynCellSet => ValueLane::HyloValue,
            P2IrIntrinsic::DynEnvGet | P2IrIntrinsic::DynEnvSet => ValueLane::HyloValue,
            P2IrIntrinsic::DynEnvGetNumber => ValueLane::F64Number,
            _ => ValueLane::F64Number,
        },
        P2IrExpr::Field { .. } => ValueLane::F64Number,
        P2IrExpr::StructField { .. } => ValueLane::F64Number,
        P2IrExpr::Index { .. } | P2IrExpr::StaticArrayIndex { .. } => ValueLane::F64Number,
        P2IrExpr::HyloIndex { .. } => ValueLane::HyloValue,
        P2IrExpr::HyloArrayLength { .. } => ValueLane::F64Number,
        P2IrExpr::HyloArraySameValue { .. } => ValueLane::F64Number,
        P2IrExpr::StructIndex { .. } => ValueLane::F64Number,
        P2IrExpr::PairKey { .. } => ValueLane::F64Number,
        P2IrExpr::Binary { .. } => ValueLane::F64Number,
        P2IrExpr::Update { .. } => ValueLane::F64Number,
        P2IrExpr::Method { method, .. } => match method {
            P2IrMethod::ArrayConcat | P2IrMethod::MapValues | P2IrMethod::SetValues => {
                ValueLane::NativeHandle
            }
            _ => ValueLane::F64Number,
        },
        P2IrExpr::Conditional {
            when_true,
            when_false,
            ..
        } => {
            let true_lane = infer_lane_for_expr(when_true, env);
            let false_lane = infer_lane_for_expr(when_false, env);
            if true_lane == false_lane {
                true_lane
            } else {
                ValueLane::Unknown
            }
        }
        P2IrExpr::Logical { .. } => ValueLane::F64Number,
        P2IrExpr::Not { .. } => ValueLane::F64Number,
        // FnVal is a FUNCTION-tagged HyloValue descriptor.
        P2IrExpr::FnVal { .. } => ValueLane::HyloValue,
        P2IrExpr::ClosureVal { .. } => ValueLane::HyloValue,
    }
}

fn initial_lane_env_for_function(func: &P2IrFunction) -> ValueLaneEnv {
    let mut env = ValueLaneEnv::new();
    // All existing native ABI parameters are f64 until a typed function ABI is
    // introduced. This is an entry boundary, not a dynamic-value assertion.
    for (index, param) in func.params.iter().enumerate() {
        let lane = if index == 0 && param == "__hylo_environment" {
            ValueLane::ClosureEnvironmentHandle
        } else {
            ValueLane::F64Number
        };
        env.insert(param.clone(), lane);
    }
    env
}

/// Verify that no HyloValue reaches an f64 or handle op in a single function.
pub fn verify_function_lanes(func: &P2IrFunction, env: &ValueLaneEnv) -> Vec<ValueLaneError> {
    let mut errors = Vec::new();
    let mut env = env.clone();
    verify_stmts_lanes(&func.body, &func.name, &mut env, &mut errors);
    let mut unique = Vec::new();
    for error in errors {
        if !unique.contains(&error) {
            unique.push(error);
        }
    }
    unique
}

fn verify_stmts_lanes(
    stmts: &[P2IrStmt],
    function: &str,
    env: &mut ValueLaneEnv,
    errors: &mut Vec<ValueLaneError>,
) {
    for stmt in stmts {
        match stmt {
            P2IrStmt::DebugLine { .. } => {}
            P2IrStmt::Let { name, value } => {
                verify_expr_lanes(value, function, env, errors);
                env.insert(name.clone(), infer_lane_for_expr(value, env));
            }
            P2IrStmt::Assign { name, value } => {
                verify_expr_lanes(value, function, env, errors);
                env.assign(name, infer_lane_for_expr(value, env));
            }
            P2IrStmt::Call { args, .. } => {
                for arg in args {
                    verify_expr_lanes(arg, function, env, errors);
                }
            }
            P2IrStmt::AssignField { target, value, .. } => {
                verify_expr_lanes(target, function, env, errors);
                verify_expr_lanes(value, function, env, errors);
            }
            P2IrStmt::AssignIndex {
                target,
                index,
                value,
            } => {
                verify_expr_lanes(target, function, env, errors);
                verify_expr_lanes(index, function, env, errors);
                verify_expr_lanes(value, function, env, errors);
            }
            P2IrStmt::StaticAssignIndex {
                target,
                index,
                value,
            }
            | P2IrStmt::StaticAssignIndexNoLength {
                target,
                index,
                value,
            } => {
                check_native_handle(target, function, "StaticAssignIndex.target", env, errors);
                check_numeric_scalar(index, function, "StaticAssignIndex.index", env, errors);
                check_numeric_scalar(value, function, "StaticAssignIndex.value", env, errors);
                verify_expr_lanes(target, function, env, errors);
                verify_expr_lanes(index, function, env, errors);
                verify_expr_lanes(value, function, env, errors);
            }
            P2IrStmt::AssignStructField {
                target,
                index,
                value,
                ..
            } => {
                verify_expr_lanes(target, function, env, errors);
                verify_expr_lanes(index, function, env, errors);
                verify_expr_lanes(value, function, env, errors);
            }
            P2IrStmt::Method { target, args, .. } => {
                verify_expr_lanes(target, function, env, errors);
                for arg in args {
                    verify_expr_lanes(arg, function, env, errors);
                }
            }
            P2IrStmt::StaticArrayPush { target, value } => {
                // This is an S1 sink, not a generic container method. Exact
                // lanes are mandatory: a HyloValue, property key, handle, or
                // unresolved join may not reach the direct f64 store.
                check_native_handle(target, function, "StaticArrayPush.target", env, errors);
                check_numeric_scalar(value, function, "StaticArrayPush.value", env, errors);
                verify_expr_lanes(target, function, env, errors);
                verify_expr_lanes(value, function, env, errors);
            }
            P2IrStmt::StructArrayPush { target, value, .. } => {
                verify_expr_lanes(target, function, env, errors);
                verify_expr_lanes(value, function, env, errors);
            }
            P2IrStmt::StructArrayPushFields { target, values, .. } => {
                verify_expr_lanes(target, function, env, errors);
                for field in values {
                    verify_expr_lanes(&field.value, function, env, errors);
                }
            }
            P2IrStmt::Block { body } => {
                let before = env.clone();
                let mut block_env = env.child();
                verify_stmts_lanes(body, function, &mut block_env, errors);
                env.merge_visible_from(&before, &block_env, &block_env);
            }
            P2IrStmt::If {
                condition,
                then_body,
                else_body,
            } => {
                verify_expr_lanes(condition, function, env, errors);
                check_numeric_scalar(condition, function, "if.condition", env, errors);
                let before = env.clone();
                let mut then_env = before.child();
                let mut else_env = before.child();
                verify_stmts_lanes(then_body, function, &mut then_env, errors);
                verify_stmts_lanes(else_body, function, &mut else_env, errors);
                env.merge_visible_from(&before, &then_env, &else_env);
            }
            P2IrStmt::While {
                condition, body, ..
            } => {
                verify_expr_lanes(condition, function, env, errors);
                check_numeric_scalar(condition, function, "while.condition", env, errors);
                verify_loop_lanes(body, function, env, errors, false);
            }
            P2IrStmt::ParallelFor {
                condition, body, ..
            } => {
                verify_expr_lanes(condition, function, env, errors);
                check_numeric_scalar(condition, function, "parallel-for.condition", env, errors);
                verify_loop_lanes(body, function, env, errors, false);
            }
            P2IrStmt::DoWhile { body, condition } => {
                verify_loop_lanes(body, function, env, errors, true);
                verify_expr_lanes(condition, function, env, errors);
                check_numeric_scalar(condition, function, "do-while.condition", env, errors);
            }
            P2IrStmt::Return { value } | P2IrStmt::Throw { value } => {
                verify_expr_lanes(value, function, env, errors);
            }
            P2IrStmt::TryCatch {
                try_body,
                catch_name,
                catch_body,
            } => {
                let before = env.clone();
                let mut try_env = before.child();
                let mut catch_env = before.child();
                catch_env.insert(catch_name.clone(), ValueLane::HyloValue);
                verify_stmts_lanes(try_body, function, &mut try_env, errors);
                verify_stmts_lanes(catch_body, function, &mut catch_env, errors);
                env.merge_visible_from(&before, &try_env, &catch_env);
            }
            P2IrStmt::Break | P2IrStmt::Continue => {}
        }
    }
}

/// Propagate lanes through a loop to a fixed point. A `while`/parallel loop may
/// execute zero times, while `do` executes its body once before that merge.
fn verify_loop_lanes(
    body: &[P2IrStmt],
    function: &str,
    env: &mut ValueLaneEnv,
    errors: &mut Vec<ValueLaneError>,
    executes_once: bool,
) {
    let entry = env.clone();
    let mut current = entry.clone();
    let mut first_iteration = true;

    // There are five lanes, so a converging frame cannot need many passes. The
    // bound makes a malformed IR unable to make the validator itself loop.
    for _ in 0..16 {
        let mut body_env = current.child();
        verify_stmts_lanes(body, function, &mut body_env, errors);

        let mut next = entry.clone();
        if executes_once && first_iteration {
            next.merge_visible_from(&entry, &body_env, &body_env);
        } else {
            next.merge_visible_from(&entry, &entry, &body_env);
        }
        first_iteration = false;
        if next == current {
            *env = next;
            return;
        }
        current = next;
    }

    *env = current;
}

/// Check that a P2 IR expression doesn't pass a dynamic representation into a
/// numeric or native-handle op. Walk sub-expressions recursively.
fn verify_expr_lanes(
    expr: &P2IrExpr,
    function: &str,
    env: &ValueLaneEnv,
    errors: &mut Vec<ValueLaneError>,
) {
    match expr {
        P2IrExpr::Binary { op, left, right } => {
            let op_name = format!("Binary::{op:?}");
            check_not_hylo(left, function, &op_name, env, errors);
            check_not_hylo(right, function, &op_name, env, errors);
            verify_expr_lanes(left, function, env, errors);
            verify_expr_lanes(right, function, env, errors);
        }
        P2IrExpr::Intrinsic { intrinsic, args } => {
            if matches!(intrinsic, P2IrIntrinsic::DynCellCreate) {
                if infer_lane_for_expr(&args[0], env) != ValueLane::HyloValue {
                    errors.push(ValueLaneError::ExpectedHyloValue {
                        function: function.to_string(),
                        op: "DynCellCreate.initialValue".to_string(),
                    });
                }
            }
            if matches!(intrinsic, P2IrIntrinsic::DynCellGet | P2IrIntrinsic::DynCellSet)
                && infer_lane_for_expr(&args[0], env) != ValueLane::CaptureCellHandle
            {
                errors.push(ValueLaneError::HyloValueInHandleOp {
                    function: function.to_string(),
                    op: format!("{intrinsic:?}.cell"),
                });
            }
            if matches!(intrinsic, P2IrIntrinsic::DynCellSet)
                && infer_lane_for_expr(&args[1], env) != ValueLane::HyloValue
            {
                errors.push(ValueLaneError::ExpectedHyloValue {
                    function: function.to_string(),
                    op: "DynCellSet.value".to_string(),
                });
            }
            if matches!(
                intrinsic,
                P2IrIntrinsic::DynEnvCell
                    | P2IrIntrinsic::DynEnvGet
                    | P2IrIntrinsic::DynEnvGetNumber
                    | P2IrIntrinsic::DynEnvSet
            ) && infer_lane_for_expr(&args[0], env) != ValueLane::ClosureEnvironmentHandle
            {
                errors.push(ValueLaneError::HyloValueInHandleOp {
                    function: function.to_string(),
                    op: format!("{intrinsic:?}.environment"),
                });
            }
            if matches!(
                intrinsic,
                P2IrIntrinsic::DynEnvCell
                    | P2IrIntrinsic::DynEnvGet
                    | P2IrIntrinsic::DynEnvGetNumber
                    | P2IrIntrinsic::DynEnvSet
            ) {
                check_numeric_scalar(
                    &args[1],
                    function,
                    &format!("{intrinsic:?}.slot"),
                    env,
                    errors,
                );
            }
            if matches!(intrinsic, P2IrIntrinsic::DynEnvSet)
                && infer_lane_for_expr(&args[2], env) != ValueLane::HyloValue
            {
                errors.push(ValueLaneError::ExpectedHyloValue {
                    function: function.to_string(),
                    op: "DynEnvSet.value".to_string(),
                });
            }
            // The slot accessors carry the memo between the handle and the key,
            // so the key is at index 2 rather than 1. Checking it is what keeps
            // a hoisted slot from being paired with a key the guard never
            // resolved it from.
            if args.len() >= 3
                && matches!(
                    intrinsic,
                    P2IrIntrinsic::DynSlotGet | P2IrIntrinsic::DynSlotSet
                )
            {
                check_native_handle(&args[0], function, &format!("{intrinsic:?}.target"), env, errors);
                check_property_key(&args[2], function, &format!("{intrinsic:?}.key"), env, errors);
            }
            if args.len() >= 2 && matches!(intrinsic, P2IrIntrinsic::DynSlot) {
                check_native_handle(&args[0], function, &format!("{intrinsic:?}.target"), env, errors);
                check_property_key(&args[1], function, &format!("{intrinsic:?}.key"), env, errors);
            }
            if args.len() >= 2 && matches!(
                intrinsic,
                P2IrIntrinsic::DynGet
                    | P2IrIntrinsic::DynSet
                    | P2IrIntrinsic::DynDefineProperty
                    | P2IrIntrinsic::DynDefineAccessor
                    | P2IrIntrinsic::DynGetOwnPropertyDescriptor
                    | P2IrIntrinsic::DynDelete
                    | P2IrIntrinsic::DynHasOwn
                    | P2IrIntrinsic::DynHas
            ) {
                check_native_handle(&args[0], function, &format!("{intrinsic:?}.target"), env, errors);
                check_property_key(&args[1], function, &format!("{intrinsic:?}.key"), env, errors);
            }
            if args.len() >= 2 && matches!(intrinsic, P2IrIntrinsic::DynGetValue) {
                if infer_lane_for_expr(&args[0], env) != ValueLane::HyloValue {
                    errors.push(ValueLaneError::ExpectedHyloValue {
                        function: function.to_string(),
                        op: format!("{intrinsic:?}.receiver"),
                    });
                }
                check_property_key(&args[1], function, &format!("{intrinsic:?}.key"), env, errors);
            }
            if args.len() == 2
                && matches!(
                    intrinsic,
                    P2IrIntrinsic::DynAdd
                        | P2IrIntrinsic::DynLessThan
                        | P2IrIntrinsic::DynLessThanEq
                        | P2IrIntrinsic::DynGreaterThan
                        | P2IrIntrinsic::DynGreaterThanEq
                        | P2IrIntrinsic::DynStrictEq
                        | P2IrIntrinsic::DynStrictNe
                        | P2IrIntrinsic::DynSameValue
                )
            {
                for (index, arg) in args.iter().enumerate() {
                    if !matches!(
                        infer_lane_for_expr(arg, env),
                        ValueLane::HyloValue | ValueLane::PropertyKey
                    ) {
                        errors.push(ValueLaneError::ExpectedHyloValue {
                            function: function.to_string(),
                            op: format!("{intrinsic:?}.operand{index}"),
                        });
                    }
                }
            }
            if args.len() == 1
                && matches!(
                    intrinsic,
                    P2IrIntrinsic::DynToBoolean | P2IrIntrinsic::DynTypeof
                )
            {
                if infer_lane_for_expr(&args[0], env) != ValueLane::HyloValue {
                    errors.push(ValueLaneError::ExpectedHyloValue {
                        function: function.to_string(),
                        op: format!("{intrinsic:?}.value"),
                    });
                }
            }
            if args.len() == 1 && matches!(intrinsic, P2IrIntrinsic::DynToPropertyKey) {
                if !matches!(
                    infer_lane_for_expr(&args[0], env),
                    ValueLane::HyloValue | ValueLane::PropertyKey
                ) {
                    errors.push(ValueLaneError::ExpectedHyloValue {
                        function: function.to_string(),
                        op: format!("{intrinsic:?}.value"),
                    });
                }
            }
            let is_dyn_op = matches!(
                intrinsic,
                P2IrIntrinsic::DynGet
                    | P2IrIntrinsic::DynSlot
                    | P2IrIntrinsic::DynSlotGet
                    | P2IrIntrinsic::DynSlotSet
                    | P2IrIntrinsic::DynGetValue
                    | P2IrIntrinsic::DynGetOwnPropertyDescriptor
                    | P2IrIntrinsic::DynToNumber
                    | P2IrIntrinsic::DynToBoolean
                    | P2IrIntrinsic::DynTypeof
                    | P2IrIntrinsic::DynToPropertyKey
                    | P2IrIntrinsic::DynIsArray
                    | P2IrIntrinsic::DynPrivateGet
                    | P2IrIntrinsic::DynPrivateSet
                    | P2IrIntrinsic::DynPrivateDefine
                    | P2IrIntrinsic::DynPrivateHas
                    | P2IrIntrinsic::DynPrivateDefineAccessor
                    | P2IrIntrinsic::DynHasOwnValue
                    | P2IrIntrinsic::DynDeleteValue
                    | P2IrIntrinsic::DynGetOwnPropertyDescriptorValue
                    | P2IrIntrinsic::DynReceiverHandle
                    | P2IrIntrinsic::DynAdd
                    | P2IrIntrinsic::DynLessThan
                    | P2IrIntrinsic::DynLessThanEq
                    | P2IrIntrinsic::DynGreaterThan
                    | P2IrIntrinsic::DynGreaterThanEq
                    | P2IrIntrinsic::DynAssumeHylo
                    | P2IrIntrinsic::DynSet
                    | P2IrIntrinsic::DynDefineProperty
                    | P2IrIntrinsic::DynDefineAccessor
                    | P2IrIntrinsic::DynDelete
                    | P2IrIntrinsic::DynHasOwn
                    | P2IrIntrinsic::DynHas
                    | P2IrIntrinsic::DynOwnKeysGet
                    | P2IrIntrinsic::DynBoxObject
                    | P2IrIntrinsic::DynBoxNumber
                    | P2IrIntrinsic::DynUnboxObject
                    | P2IrIntrinsic::DynBoxArray
                    | P2IrIntrinsic::DynUnboxArray
                    | P2IrIntrinsic::DynBoxBool
                    | P2IrIntrinsic::DynBoxNull
                    | P2IrIntrinsic::DynBoxUndefined
                    | P2IrIntrinsic::DynBoxSymbolIterator
                    | P2IrIntrinsic::DynBoxSymbolToPrimitive
                    | P2IrIntrinsic::DynBoxStaticSymbol
                    | P2IrIntrinsic::DynIsUndefined
                    | P2IrIntrinsic::DynStrictEq
                    | P2IrIntrinsic::DynStrictNe
                    | P2IrIntrinsic::DynSameValue
                    // DynCallFn: arg[0] is a FUNCTION-tagged HyloValue; intentional.
                    | P2IrIntrinsic::DynCallFn
                    | P2IrIntrinsic::DynCallHylo
                    | P2IrIntrinsic::DynCallMethod
                    | P2IrIntrinsic::DynInvoke
                    | P2IrIntrinsic::DynCellCreate
                    | P2IrIntrinsic::DynCellGet
                    | P2IrIntrinsic::DynCellSet
                    | P2IrIntrinsic::DynEnvCell
                    | P2IrIntrinsic::DynEnvGet
                    | P2IrIntrinsic::DynEnvGetNumber
                    | P2IrIntrinsic::DynEnvSet
            );
            if !is_dyn_op {
                let op_name = format!("Intrinsic::{intrinsic:?}");
                for arg in args {
                    check_not_hylo(arg, function, &op_name, env, errors);
                }
            }
            for arg in args {
                verify_expr_lanes(arg, function, env, errors);
            }
        }
        P2IrExpr::Index { target, index } => {
            check_not_hylo_or_hylo_array(target, function, "Index.target", env, errors);
            check_not_hylo(index, function, "Index", env, errors);
            verify_expr_lanes(target, function, env, errors);
            verify_expr_lanes(index, function, env, errors);
        }
        P2IrExpr::StaticArrayIndex { target, index } => {
            check_native_handle(target, function, "StaticArrayIndex.target", env, errors);
            check_numeric_scalar(index, function, "StaticArrayIndex.index", env, errors);
            verify_expr_lanes(target, function, env, errors);
            verify_expr_lanes(index, function, env, errors);
        }
        P2IrExpr::HyloIndex { target, index } => {
            check_hylo_array_handle(target, function, "HyloIndex", env, errors);
            check_not_hylo(index, function, "HyloIndex", env, errors);
            verify_expr_lanes(target, function, env, errors);
            verify_expr_lanes(index, function, env, errors);
        }
        P2IrExpr::HyloArrayLength { target } => {
            check_hylo_array_handle(target, function, "HyloArrayLength", env, errors);
            verify_expr_lanes(target, function, env, errors);
        }
        P2IrExpr::DynOwnPropertyNames { target, .. } => {
            check_native_handle(target, function, "DynOwnPropertyNames", env, errors);
            verify_expr_lanes(target, function, env, errors);
        }
        P2IrExpr::HyloArraySameValue { left, right } => {
            check_hylo_array_handle(left, function, "HyloArraySameValue.left", env, errors);
            check_hylo_array_handle(right, function, "HyloArraySameValue.right", env, errors);
            verify_expr_lanes(left, function, env, errors);
            verify_expr_lanes(right, function, env, errors);
        }
        P2IrExpr::StructIndex { target, index, .. } => {
            check_not_hylo(target, function, "StructIndex", env, errors);
            check_not_hylo(index, function, "StructIndex", env, errors);
            verify_expr_lanes(target, function, env, errors);
            verify_expr_lanes(index, function, env, errors);
        }
        P2IrExpr::Field { target, .. } => {
            check_not_hylo(target, function, "Field", env, errors);
            verify_expr_lanes(target, function, env, errors);
        }
        P2IrExpr::StructField { target, index, .. } => {
            check_not_hylo(target, function, "StructField", env, errors);
            check_not_hylo(index, function, "StructField", env, errors);
            verify_expr_lanes(target, function, env, errors);
            verify_expr_lanes(index, function, env, errors);
        }
        P2IrExpr::PairKey { left, right } => {
            check_not_hylo(left, function, "PairKey", env, errors);
            check_not_hylo(right, function, "PairKey", env, errors);
            verify_expr_lanes(left, function, env, errors);
            verify_expr_lanes(right, function, env, errors);
        }
        P2IrExpr::Method { target, args, .. } => {
            check_not_hylo(target, function, "Method", env, errors);
            for arg in args {
                check_not_hylo(arg, function, "Method", env, errors);
                verify_expr_lanes(arg, function, env, errors);
            }
            verify_expr_lanes(target, function, env, errors);
        }
        P2IrExpr::Update { .. } => {
            // Update modifies a local in place; if the local were HyloValue
            // that would be a numeric op — but Update always resolves a delta
            // on an f64 local (per IR semantics). No sub-expressions to walk.
        }
        // Containers and terminals: recurse into sub-expressions but don't
        // impose numeric-op constraints on them.
        P2IrExpr::Record { fields, .. } => {
            for field in fields {
                verify_expr_lanes(&field.value, function, env, errors);
            }
        }
        P2IrExpr::Array {
            elements,
            capacity_expr,
            ..
        } => {
            for el in elements {
                verify_expr_lanes(el, function, env, errors);
            }
            if let Some(cap) = capacity_expr {
                verify_expr_lanes(cap, function, env, errors);
            }
        }
        P2IrExpr::HyloArray {
            elements,
            capacity_expr,
            ..
        } => {
            for el in elements {
                if !matches!(infer_lane_for_expr(el, env), ValueLane::HyloValue | ValueLane::PropertyKey) {
                    errors.push(ValueLaneError::ExpectedHyloValue {
                        function: function.to_string(),
                        op: "HyloArray.element".to_string(),
                    });
                }
                verify_expr_lanes(el, function, env, errors);
            }
            if let Some(cap) = capacity_expr {
                check_not_hylo(cap, function, "HyloArray.capacity", env, errors);
                verify_expr_lanes(cap, function, env, errors);
            }
        }
        P2IrExpr::StructArray { capacity_expr, .. } => {
            if let Some(cap) = capacity_expr {
                verify_expr_lanes(cap, function, env, errors);
            }
        }
        P2IrExpr::StringTemplate { parts } => {
            for part in parts {
                if let crate::codegen_ir::StringTemplatePart::Number(e) = part {
                    verify_expr_lanes(e, function, env, errors);
                }
            }
        }
        P2IrExpr::Call { args, .. } => {
            for arg in args {
                verify_expr_lanes(arg, function, env, errors);
            }
        }
        P2IrExpr::ClosureVal { captures, .. } => {
            for capture in captures {
                verify_expr_lanes(capture.expr(), function, env, errors);
                if let crate::codegen_ir::P2IrClosureCapture::Cell(cell) = capture
                    && infer_lane_for_expr(cell, env) != ValueLane::CaptureCellHandle
                {
                    errors.push(ValueLaneError::HyloValueInHandleOp {
                        function: function.to_string(),
                        op: "ClosureVal.captureCell".to_string(),
                    });
                }
            }
        }
        P2IrExpr::Conditional {
            condition,
            when_true,
            when_false,
        } => {
            verify_expr_lanes(condition, function, env, errors);
            check_numeric_scalar(condition, function, "conditional.condition", env, errors);
            verify_expr_lanes(when_true, function, env, errors);
            verify_expr_lanes(when_false, function, env, errors);
        }
        P2IrExpr::Logical { left, right, .. } => {
            verify_expr_lanes(left, function, env, errors);
            check_numeric_scalar(left, function, "logical.left", env, errors);
            verify_expr_lanes(right, function, env, errors);
        }
        P2IrExpr::Not { value } => {
            verify_expr_lanes(value, function, env, errors);
            check_numeric_scalar(value, function, "not.value", env, errors);
        }
        // Leaf nodes: nothing to check.
        P2IrExpr::Const(_)
        | P2IrExpr::Undefined
        | P2IrExpr::Tag(_)
        | P2IrExpr::Local(_)
        | P2IrExpr::Map
        | P2IrExpr::Set
        | P2IrExpr::MapWithCapacity { .. }
        | P2IrExpr::SetWithCapacity { .. }
        | P2IrExpr::StringMap
        // FnVal is a leaf — FUNCTION-tagged HyloValue constant; no sub-expressions.
        | P2IrExpr::FnVal { .. } => {}
    }
}

fn check_not_hylo(
    expr: &P2IrExpr,
    function: &str,
    op: &str,
    env: &ValueLaneEnv,
    errors: &mut Vec<ValueLaneError>,
) {
    if matches!(
        infer_lane_for_expr(expr, env),
        ValueLane::HyloValue | ValueLane::PropertyKey | ValueLane::HyloValueArrayHandle
    ) {
        errors.push(ValueLaneError::HyloValueInNumericOp {
            function: function.to_string(),
            op: op.to_string(),
        });
    }
}

fn check_native_handle(
    expr: &P2IrExpr,
    function: &str,
    op: &str,
    env: &ValueLaneEnv,
    errors: &mut Vec<ValueLaneError>,
) {
    if infer_lane_for_expr(expr, env) != ValueLane::NativeHandle {
        errors.push(ValueLaneError::HyloValueInHandleOp {
            function: function.to_string(),
            op: op.to_string(),
        });
    }
}

/// The proven-static numeric push is narrower than ordinary numeric operations:
/// its value flows directly to an f64 arena slot, so accepting an arbitrary
/// non-Hylo lane would make a native handle or unresolved join look numeric.
fn check_numeric_scalar(
    expr: &P2IrExpr,
    function: &str,
    op: &str,
    env: &ValueLaneEnv,
    errors: &mut Vec<ValueLaneError>,
) {
    if !matches!(
        infer_lane_for_expr(expr, env),
        ValueLane::F64Number | ValueLane::I64Int
    ) {
        errors.push(ValueLaneError::HyloValueInNumericOp {
            function: function.to_string(),
            op: op.to_string(),
        });
    }
}

/// Ordinary numeric array/index code predates the full container lane system
/// and has some generic native producers.  Preserve that S1-compatible
/// contract, but mechanically reject both a generic HyloValue and the distinct
/// HyloValue-array handle from entering its numeric storage path.
fn check_not_hylo_or_hylo_array(
    expr: &P2IrExpr,
    function: &str,
    op: &str,
    env: &ValueLaneEnv,
    errors: &mut Vec<ValueLaneError>,
) {
    match infer_lane_for_expr(expr, env) {
        ValueLane::HyloValue => errors.push(ValueLaneError::HyloValueInNumericOp {
            function: function.to_string(),
            op: op.to_string(),
        }),
        ValueLane::HyloValueArrayHandle => errors.push(ValueLaneError::HyloValueInHandleOp {
            function: function.to_string(),
            op: op.to_string(),
        }),
        _ => {}
    }
}

fn check_hylo_array_handle(
    expr: &P2IrExpr,
    function: &str,
    op: &str,
    env: &ValueLaneEnv,
    errors: &mut Vec<ValueLaneError>,
) {
    if infer_lane_for_expr(expr, env) != ValueLane::HyloValueArrayHandle {
        errors.push(ValueLaneError::HyloValueInHandleOp {
            function: function.to_string(),
            op: op.to_string(),
        });
    }
}

fn check_property_key(
    expr: &P2IrExpr,
    function: &str,
    op: &str,
    env: &ValueLaneEnv,
    errors: &mut Vec<ValueLaneError>,
) {
    if infer_lane_for_expr(expr, env) != ValueLane::PropertyKey {
        errors.push(ValueLaneError::InvalidPropertyKey {
            function: function.to_string(),
            op: op.to_string(),
        });
    }
}

/// Verify value lanes across all functions in the IR.
pub fn verify_value_lanes(ir: &P2ExecutableIr) -> Vec<ValueLaneError> {
    let mut errors = Vec::new();
    let env = initial_lane_env_for_function(&ir.entry);
    errors.extend(verify_function_lanes(&ir.entry, &env));
    for func in &ir.functions {
        let env = initial_lane_env_for_function(func);
        errors.extend(verify_function_lanes(func, &env));
    }
    errors
}

/// Build a ValueLaneEnv from a slice of (name, lane) pairs. Used in tests.
pub fn make_hylo_value_env(locals: &[(&str, ValueLane)]) -> ValueLaneEnv {
    let mut env = ValueLaneEnv::new();
    for (name, lane) in locals {
        env.insert((*name).to_string(), *lane);
    }
    env
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codegen_ir::{
        CODEGEN_IR_VERSION, P2ExecutableIr, P2IrBinaryOp, P2IrExpr, P2IrFunction, P2IrStmt,
    };

    fn make_func(name: &str, params: Vec<&str>, body: Vec<P2IrStmt>) -> P2IrFunction {
        P2IrFunction {
            span: None,
            name: name.to_string(),
            params: params.iter().map(|s| s.to_string()).collect(),
            body,
        }
    }

    fn make_ir(entry: P2IrFunction, functions: Vec<P2IrFunction>) -> P2ExecutableIr {
        P2ExecutableIr {
            schema_version: CODEGEN_IR_VERSION,
            name: "test".to_string(),
            expected: 0,
            functions,
            entry,
        }
    }

    /// Test 1: rejection by construction — a local flagged HyloValue reaching a Binary op.
    #[test]
    fn hylo_value_in_binary_op_is_rejected() {
        let env = make_hylo_value_env(&[("x", ValueLane::HyloValue)]);
        let func = make_func(
            "entry",
            vec![],
            vec![P2IrStmt::Return {
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Local("x".to_string())),
                    right: Box::new(P2IrExpr::Const(1.0)),
                },
            }],
        );
        // Supply the env directly so x is treated as HyloValue.
        let errs = verify_function_lanes(&func, &env);
        assert!(
            !errs.is_empty(),
            "expected rejection when HyloValue reaches a Binary op"
        );
        assert!(
            errs.iter()
                .any(|e| matches!(e, ValueLaneError::HyloValueInNumericOp { .. })),
            "expected HyloValueInNumericOp error"
        );
    }

    /// Test 2: a static function with only Const, Binary, Return — zero errors.
    #[test]
    fn static_function_has_no_lane_errors() {
        let func = make_func(
            "entry",
            vec![],
            vec![P2IrStmt::Return {
                value: P2IrExpr::Binary {
                    op: P2IrBinaryOp::Add,
                    left: Box::new(P2IrExpr::Const(1.0)),
                    right: Box::new(P2IrExpr::Const(2.0)),
                },
            }],
        );
        let ir = make_ir(func, vec![]);
        let errs = verify_value_lanes(&ir);
        assert!(errs.is_empty(), "expected zero lane errors for static IR");
    }

    #[test]
    fn static_array_push_requires_native_handle_and_numeric_scalar() {
        let target_env = make_hylo_value_env(&[("boxed", ValueLane::HyloValue)]);
        let target_func = make_func(
            "entry",
            vec![],
            vec![P2IrStmt::StaticArrayPush {
                target: P2IrExpr::Local("boxed".to_string()),
                value: P2IrExpr::Const(1.0),
            }],
        );
        let target_errors = verify_function_lanes(&target_func, &target_env);
        assert!(target_errors.iter().any(|error| matches!(
            error,
            ValueLaneError::HyloValueInHandleOp { op, .. } if op == "StaticArrayPush.target"
        )));

        let value_env = make_hylo_value_env(&[
            ("array", ValueLane::NativeHandle),
            ("boxed", ValueLane::HyloValue),
        ]);
        let value_func = make_func(
            "entry",
            vec![],
            vec![P2IrStmt::StaticArrayPush {
                target: P2IrExpr::Local("array".to_string()),
                value: P2IrExpr::Local("boxed".to_string()),
            }],
        );
        let value_errors = verify_function_lanes(&value_func, &value_env);
        assert!(value_errors.iter().any(|error| matches!(
            error,
            ValueLaneError::HyloValueInNumericOp { op, .. } if op == "StaticArrayPush.value"
        )));
    }

    #[test]
    fn static_array_index_requires_native_handle_and_numeric_operands() {
        let read_env = make_hylo_value_env(&[
            ("array", ValueLane::NativeHandle),
            ("boxed", ValueLane::HyloValue),
        ]);
        let read_func = make_func(
            "entry",
            vec![],
            vec![P2IrStmt::Return {
                value: P2IrExpr::StaticArrayIndex {
                    target: Box::new(P2IrExpr::Local("array".to_string())),
                    index: Box::new(P2IrExpr::Local("boxed".to_string())),
                },
            }],
        );
        let read_errors = verify_function_lanes(&read_func, &read_env);
        assert!(read_errors.iter().any(|error| matches!(
            error,
            ValueLaneError::HyloValueInNumericOp { op, .. } if op == "StaticArrayIndex.index"
        )));

        let write_env = make_hylo_value_env(&[
            ("boxed_array", ValueLane::HyloValue),
            ("array", ValueLane::NativeHandle),
            ("boxed", ValueLane::HyloValue),
        ]);
        let target_func = make_func(
            "entry",
            vec![],
            vec![P2IrStmt::StaticAssignIndex {
                target: P2IrExpr::Local("boxed_array".to_string()),
                index: P2IrExpr::Const(0.0),
                value: P2IrExpr::Const(1.0),
            }],
        );
        let target_errors = verify_function_lanes(&target_func, &write_env);
        assert!(target_errors.iter().any(|error| matches!(
            error,
            ValueLaneError::HyloValueInHandleOp { op, .. } if op == "StaticAssignIndex.target"
        )));

        let value_func = make_func(
            "entry",
            vec![],
            vec![P2IrStmt::StaticAssignIndex {
                target: P2IrExpr::Local("array".to_string()),
                index: P2IrExpr::Const(0.0),
                value: P2IrExpr::Local("boxed".to_string()),
            }],
        );
        let value_errors = verify_function_lanes(&value_func, &write_env);
        assert!(value_errors.iter().any(|error| matches!(
            error,
            ValueLaneError::HyloValueInNumericOp { op, .. } if op == "StaticAssignIndex.value"
        )));
    }

    /// Test 3: lane inference smoke — Const → F64Number, Array → NativeHandle.
    #[test]
    fn lane_inference_smoke() {
        let env = ValueLaneEnv::new();
        assert_eq!(
            infer_lane_for_expr(&P2IrExpr::Const(0.0), &env),
            ValueLane::F64Number
        );
        let arr = P2IrExpr::Array {
            elements: vec![],
            capacity: None,
            capacity_expr: None,
        };
        assert_eq!(infer_lane_for_expr(&arr, &env), ValueLane::NativeHandle);
    }

    /// Test 4: round-trip test — StringMap and Map both yield NativeHandle.
    #[test]
    fn string_map_and_map_infer_native_handle() {
        let env = ValueLaneEnv::new();
        assert_eq!(
            infer_lane_for_expr(&P2IrExpr::StringMap, &env),
            ValueLane::NativeHandle
        );
        assert_eq!(
            infer_lane_for_expr(&P2IrExpr::Map, &env),
            ValueLane::NativeHandle
        );
    }

    #[test]
    fn dyn_intrinsics_infer_correct_lanes() {
        use crate::codegen_ir::P2IrIntrinsic;
        let env = ValueLaneEnv::new();
        let create_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynObjCreate,
            args: vec![],
        };
        assert_eq!(
            infer_lane_for_expr(&create_expr, &env),
            ValueLane::NativeHandle
        );
        let get_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynGet,
            args: vec![P2IrExpr::Const(1.0), P2IrExpr::Const(0.0)],
        };
        assert_eq!(infer_lane_for_expr(&get_expr, &env), ValueLane::HyloValue);
        let descriptor_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynGetOwnPropertyDescriptor,
            args: vec![P2IrExpr::Const(1.0), P2IrExpr::Const(0.0)],
        };
        assert_eq!(
            infer_lane_for_expr(&descriptor_expr, &env),
            ValueLane::HyloValue
        );
        let to_number_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynToNumber,
            args: vec![get_expr.clone()],
        };
        assert_eq!(
            infer_lane_for_expr(&to_number_expr, &env),
            ValueLane::F64Number
        );
        let typeof_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynTypeof,
            args: vec![get_expr.clone()],
        };
        assert_eq!(
            infer_lane_for_expr(&typeof_expr, &env),
            ValueLane::HyloValue
        );
        let has_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynHas,
            args: vec![P2IrExpr::Const(1.0), P2IrExpr::Const(0.0)],
        };
        assert_eq!(infer_lane_for_expr(&has_expr, &env), ValueLane::F64Number);

        let strict_eq_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynStrictEq,
            args: vec![P2IrExpr::Const(1.0), P2IrExpr::Const(1.0)],
        };
        let strict_ne_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynStrictNe,
            args: vec![P2IrExpr::Const(1.0), P2IrExpr::Const(2.0)],
        };
        let box_object_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynBoxObject,
            args: vec![P2IrExpr::Const(1.0)],
        };
        let unbox_object_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynUnboxObject,
            args: vec![box_object_expr.clone()],
        };
        let box_array_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynBoxArray,
            args: vec![P2IrExpr::Const(1.0)],
        };
        let unbox_array_expr = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynUnboxArray,
            args: vec![box_array_expr.clone()],
        };
        assert_eq!(
            infer_lane_for_expr(&strict_eq_expr, &env),
            ValueLane::F64Number
        );
        assert_eq!(
            infer_lane_for_expr(&strict_ne_expr, &env),
            ValueLane::F64Number
        );
        assert_eq!(
            infer_lane_for_expr(&box_object_expr, &env),
            ValueLane::HyloValue
        );
        assert_eq!(
            infer_lane_for_expr(&unbox_object_expr, &env),
            ValueLane::NativeHandle
        );
        assert_eq!(
            infer_lane_for_expr(&box_array_expr, &env),
            ValueLane::HyloValue
        );
        assert_eq!(
            infer_lane_for_expr(&unbox_array_expr, &env),
            ValueLane::NativeHandle
        );
    }

    #[test]
    fn dyn_object_sinks_require_canonical_property_keys() {
        use crate::codegen_ir::P2IrIntrinsic;

        let valid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![
                    P2IrStmt::Let {
                        name: "object".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynObjCreate,
                            args: vec![],
                        },
                    },
                    P2IrStmt::Let {
                        name: "key".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynToPropertyKey,
                            args: vec![P2IrExpr::Intrinsic {
                                intrinsic: P2IrIntrinsic::DynBoxNumber,
                                args: vec![P2IrExpr::Const(1.0)],
                            }],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynGet,
                            args: vec![
                                P2IrExpr::Local("object".to_string()),
                                P2IrExpr::Local("key".to_string()),
                            ],
                        },
                    },
                ],
            ),
            vec![],
        );
        let valid_errors = verify_value_lanes(&valid);
        assert!(valid_errors.is_empty(), "{valid_errors:?}");

        let own_name_key = make_ir(
            make_func(
                "entry",
                vec![],
                vec![
                    P2IrStmt::Let {
                        name: "object".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynObjCreate,
                            args: vec![],
                        },
                    },
                    P2IrStmt::Let {
                        name: "names".to_string(),
                        value: P2IrExpr::DynOwnPropertyNames {
                            target: Box::new(P2IrExpr::Local("object".to_string())),
                            mode: crate::codegen_ir::DynOwnPropertyNamesMode::OwnPropertyNames,
                        },
                    },
                    P2IrStmt::Let {
                        name: "key".to_string(),
                        value: P2IrExpr::HyloIndex {
                            target: Box::new(P2IrExpr::Local("names".to_string())),
                            index: Box::new(P2IrExpr::Const(0.0)),
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynGet,
                            args: vec![
                                P2IrExpr::Local("object".to_string()),
                                P2IrExpr::Intrinsic {
                                    intrinsic: P2IrIntrinsic::DynToPropertyKey,
                                    args: vec![P2IrExpr::Intrinsic {
                                        intrinsic: P2IrIntrinsic::DynAssumeHylo,
                                        args: vec![P2IrExpr::Local("key".to_string())],
                                    }],
                                },
                            ],
                        },
                    },
                ],
            ),
            vec![],
        );
        let own_name_key_errors = verify_value_lanes(&own_name_key);
        assert!(own_name_key_errors.is_empty(), "{own_name_key_errors:?}");

        let own_presence = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::DynHasOwn,
                        args: vec![
                            P2IrExpr::Intrinsic {
                                intrinsic: P2IrIntrinsic::DynObjCreate,
                                args: vec![],
                            },
                            P2IrExpr::Intrinsic {
                                intrinsic: P2IrIntrinsic::DynBoxTag,
                                args: vec![P2IrExpr::Tag("own".to_string())],
                            },
                        ],
                    },
                }],
            ),
            vec![],
        );
        let own_presence_errors = verify_value_lanes(&own_presence);
        assert!(own_presence_errors.is_empty(), "{own_presence_errors:?}");

        let descriptor_snapshot = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::DynGetOwnPropertyDescriptor,
                        args: vec![
                            P2IrExpr::Intrinsic {
                                intrinsic: P2IrIntrinsic::DynObjCreate,
                                args: vec![],
                            },
                            P2IrExpr::Intrinsic {
                                intrinsic: P2IrIntrinsic::DynBoxTag,
                                args: vec![P2IrExpr::Tag("descriptor".to_string())],
                            },
                        ],
                    },
                }],
            ),
            vec![],
        );
        let descriptor_snapshot_errors = verify_value_lanes(&descriptor_snapshot);
        assert!(
            descriptor_snapshot_errors.is_empty(),
            "{descriptor_snapshot_errors:?}"
        );

        let invalid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![
                    P2IrStmt::Let {
                        name: "object".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynObjCreate,
                            args: vec![],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynGet,
                            args: vec![P2IrExpr::Local("object".to_string()), P2IrExpr::Const(1.0)],
                        },
                    },
                ],
            ),
            vec![],
        );
        assert!(
            verify_value_lanes(&invalid)
                .iter()
                .any(|error| matches!(error, ValueLaneError::InvalidPropertyKey { .. }))
        );

        let raw_to_property_key = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::DynToPropertyKey,
                        args: vec![P2IrExpr::Const(1.0)],
                    },
                }],
            ),
            vec![],
        );
        assert!(
            verify_value_lanes(&raw_to_property_key)
                .iter()
                .any(|error| matches!(error, ValueLaneError::ExpectedHyloValue { .. }))
        );
    }

    #[test]
    fn generic_property_read_requires_tonumber_before_arithmetic() {
        use crate::codegen_ir::P2IrIntrinsic;

        let generic_get = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynGet,
            args: vec![
                P2IrExpr::Intrinsic {
                    intrinsic: P2IrIntrinsic::DynObjCreate,
                    args: vec![],
                },
                P2IrExpr::Intrinsic {
                    intrinsic: P2IrIntrinsic::DynBoxTag,
                    args: vec![P2IrExpr::Tag("x".to_string())],
                },
            ],
        };
        let invalid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(generic_get.clone()),
                        right: Box::new(P2IrExpr::Const(1.0)),
                    },
                }],
            ),
            vec![],
        );
        assert!(
            verify_value_lanes(&invalid)
                .iter()
                .any(|error| matches!(error, ValueLaneError::HyloValueInNumericOp { .. }))
        );

        let valid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynToNumber,
                            args: vec![generic_get],
                        }),
                        right: Box::new(P2IrExpr::Const(1.0)),
                    },
                }],
            ),
            vec![],
        );
        let valid_errors = verify_value_lanes(&valid);
        assert!(valid_errors.is_empty(), "{valid_errors:?}");
    }

    #[test]
    fn generic_property_read_requires_toboolean_before_control_flow() {
        use crate::codegen_ir::P2IrIntrinsic;

        let generic_get = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynGet,
            args: vec![
                P2IrExpr::Intrinsic {
                    intrinsic: P2IrIntrinsic::DynObjCreate,
                    args: vec![],
                },
                P2IrExpr::Intrinsic {
                    intrinsic: P2IrIntrinsic::DynBoxTag,
                    args: vec![P2IrExpr::Tag("active".to_string())],
                },
            ],
        };
        let invalid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::If {
                    condition: generic_get.clone(),
                    then_body: vec![],
                    else_body: vec![],
                }],
            ),
            vec![],
        );
        assert!(
            verify_value_lanes(&invalid)
                .iter()
                .any(|error| matches!(error, ValueLaneError::HyloValueInNumericOp { .. }))
        );

        let valid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::If {
                    condition: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::DynToBoolean,
                        args: vec![generic_get],
                    },
                    then_body: vec![],
                    else_body: vec![],
                }],
            ),
            vec![],
        );
        let valid_errors = verify_value_lanes(&valid);
        assert!(valid_errors.is_empty(), "{valid_errors:?}");
    }

    #[test]
    fn generic_function_result_requires_tonumber_before_arithmetic() {
        use crate::codegen_ir::P2IrIntrinsic;

        let generic_call = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynCallHylo,
            args: vec![
                P2IrExpr::FnVal {
                    name: "identity".to_string(),
                    arity: 1,
                    hylo_abi: true,
                    receiver: false,
                },
                P2IrExpr::Intrinsic {
                    intrinsic: P2IrIntrinsic::DynBoxTag,
                    args: vec![P2IrExpr::Tag("41".to_string())],
                },
            ],
        };
        let invalid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(generic_call.clone()),
                        right: Box::new(P2IrExpr::Const(1.0)),
                    },
                }],
            ),
            vec![],
        );
        assert!(
            verify_value_lanes(&invalid)
                .iter()
                .any(|error| matches!(error, ValueLaneError::HyloValueInNumericOp { .. }))
        );

        let valid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynToNumber,
                            args: vec![generic_call],
                        }),
                        right: Box::new(P2IrExpr::Const(1.0)),
                    },
                }],
            ),
            vec![],
        );
        let valid_errors = verify_value_lanes(&valid);
        assert!(valid_errors.is_empty(), "{valid_errors:?}");
    }

    #[test]
    fn dynamic_add_result_requires_tonumber_before_numeric_reuse() {
        use crate::codegen_ir::P2IrIntrinsic;

        let dynamic_add = P2IrExpr::Intrinsic {
            intrinsic: P2IrIntrinsic::DynAdd,
            args: vec![
                P2IrExpr::Intrinsic {
                    intrinsic: P2IrIntrinsic::DynCallHylo,
                    args: vec![
                        P2IrExpr::FnVal {
                            name: "identity".to_string(),
                            arity: 1,
                            hylo_abi: true,
                            receiver: false,
                        },
                        P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynBoxTag,
                            args: vec![P2IrExpr::Tag("40".to_string())],
                        },
                    ],
                },
                P2IrExpr::Intrinsic {
                    intrinsic: P2IrIntrinsic::DynAssumeHylo,
                    args: vec![P2IrExpr::Const(2.0)],
                },
            ],
        };
        let invalid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(dynamic_add.clone()),
                        right: Box::new(P2IrExpr::Const(1.0)),
                    },
                }],
            ),
            vec![],
        );
        assert!(
            verify_value_lanes(&invalid)
                .iter()
                .any(|error| matches!(error, ValueLaneError::HyloValueInNumericOp { .. }))
        );

        let valid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynToNumber,
                            args: vec![dynamic_add],
                        }),
                        right: Box::new(P2IrExpr::Const(1.0)),
                    },
                }],
            ),
            vec![],
        );
        let valid_errors = verify_value_lanes(&valid);
        assert!(valid_errors.is_empty(), "{valid_errors:?}");
    }

    #[test]
    fn later_dynamic_assignment_does_not_retroactively_taint_a_static_use() {
        let ir = make_ir(
            make_func(
                "entry",
                vec![],
                vec![
                    P2IrStmt::Let {
                        name: "value".to_string(),
                        value: P2IrExpr::Const(1.0),
                    },
                    P2IrStmt::Let {
                        name: "sum".to_string(),
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Local("value".to_string())),
                            right: Box::new(P2IrExpr::Const(1.0)),
                        },
                    },
                    P2IrStmt::Assign {
                        name: "value".to_string(),
                        value: P2IrExpr::FnVal {
                            name: "dynamic".to_string(),
                            arity: 0,
                            hylo_abi: false,
                            receiver: false,
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Local("sum".to_string()),
                    },
                ],
            ),
            vec![],
        );

        assert!(verify_value_lanes(&ir).is_empty());
    }

    #[test]
    fn block_assignment_updates_visible_value_lane_without_leaking_block_temps() {
        let ir = make_ir(
            make_func(
                "entry",
                vec![],
                vec![
                    P2IrStmt::Let {
                        name: "object".to_string(),
                        value: P2IrExpr::Undefined,
                    },
                    P2IrStmt::Block {
                        body: vec![
                            P2IrStmt::Assign {
                                name: "object".to_string(),
                                value: P2IrExpr::Intrinsic {
                                    intrinsic: P2IrIntrinsic::DynObjCreate,
                                    args: vec![],
                                },
                            },
                            P2IrStmt::Let {
                                name: "block_temp".to_string(),
                                value: P2IrExpr::Const(1.0),
                            },
                        ],
                    },
                    P2IrStmt::Let {
                        name: "descriptor".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynGetOwnPropertyDescriptor,
                            args: vec![
                                P2IrExpr::Local("object".to_string()),
                                P2IrExpr::Intrinsic {
                                    intrinsic: P2IrIntrinsic::DynBoxTag,
                                    args: vec![P2IrExpr::Tag("foo".to_string())],
                                },
                            ],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynToBoolean,
                            args: vec![P2IrExpr::Local("descriptor".to_string())],
                        },
                    },
                ],
            ),
            vec![],
        );

        assert!(verify_value_lanes(&ir).is_empty());
    }

    #[test]
    fn branch_merge_rejects_a_numeric_use_without_a_dominating_unbox() {
        let ir = make_ir(
            make_func(
                "entry",
                vec![],
                vec![
                    P2IrStmt::Let {
                        name: "value".to_string(),
                        value: P2IrExpr::Const(1.0),
                    },
                    P2IrStmt::If {
                        condition: P2IrExpr::Const(1.0),
                        then_body: vec![P2IrStmt::Assign {
                            name: "value".to_string(),
                            value: P2IrExpr::FnVal {
                                name: "dynamic".to_string(),
                                arity: 0,
                                hylo_abi: false,
                                receiver: false,
                            },
                        }],
                        else_body: vec![],
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(P2IrExpr::Local("value".to_string())),
                            right: Box::new(P2IrExpr::Const(1.0)),
                        },
                    },
                ],
            ),
            vec![],
        );

        assert!(
            verify_value_lanes(&ir)
                .iter()
                .any(|error| matches!(error, ValueLaneError::HyloValueInNumericOp { .. }))
        );
    }

    #[test]
    fn loop_fixed_point_checks_the_second_iteration_lane() {
        let ir = make_ir(
            make_func(
                "entry",
                vec![],
                vec![
                    P2IrStmt::Let {
                        name: "value".to_string(),
                        value: P2IrExpr::Const(1.0),
                    },
                    P2IrStmt::While {
                        condition: P2IrExpr::Const(1.0),
                        body: vec![
                            P2IrStmt::Let {
                                name: "next".to_string(),
                                value: P2IrExpr::Binary {
                                    op: P2IrBinaryOp::Add,
                                    left: Box::new(P2IrExpr::Local("value".to_string())),
                                    right: Box::new(P2IrExpr::Const(1.0)),
                                },
                            },
                            P2IrStmt::Assign {
                                name: "value".to_string(),
                                value: P2IrExpr::FnVal {
                                    name: "dynamic".to_string(),
                                    arity: 0,
                                    hylo_abi: false,
                                    receiver: false,
                                },
                            },
                        ],
                        frame_scoped: false,
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Const(0.0),
                    },
                ],
            ),
            vec![],
        );

        assert!(
            verify_value_lanes(&ir)
                .iter()
                .any(|error| matches!(error, ValueLaneError::HyloValueInNumericOp { .. }))
        );
    }

    #[test]
    fn hylo_array_index_is_a_hylo_value_and_needs_an_unbox_before_arithmetic() {
        let ir = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Binary {
                        op: P2IrBinaryOp::Add,
                        left: Box::new(P2IrExpr::HyloIndex {
                            target: Box::new(P2IrExpr::HyloArray {
                                elements: vec![P2IrExpr::Intrinsic {
                                    intrinsic: P2IrIntrinsic::DynBoxTag,
                                    args: vec![P2IrExpr::Tag("name".to_string())],
                                }],
                                capacity: None,
                                capacity_expr: None,
                            }),
                            index: Box::new(P2IrExpr::Const(0.0)),
                        }),
                        right: Box::new(P2IrExpr::Const(1.0)),
                    },
                }],
            ),
            vec![],
        );

        assert!(
            verify_value_lanes(&ir)
                .iter()
                .any(|error| matches!(error, ValueLaneError::HyloValueInNumericOp { .. }))
        );
    }

    #[test]
    fn dynamic_property_key_and_hylo_array_handle_are_rejected_by_arithmetic() {
        let cases = [
            P2IrExpr::Intrinsic {
                intrinsic: P2IrIntrinsic::DynBoxTag,
                args: vec![P2IrExpr::Tag("name".to_string())],
            },
            P2IrExpr::HyloArray {
                elements: vec![],
                capacity: None,
                capacity_expr: None,
            },
        ];

        for left in cases {
            let ir = make_ir(
                make_func(
                    "entry",
                    vec![],
                    vec![P2IrStmt::Return {
                        value: P2IrExpr::Binary {
                            op: P2IrBinaryOp::Add,
                            left: Box::new(left),
                            right: Box::new(P2IrExpr::Const(1.0)),
                        },
                    }],
                ),
                vec![],
            );

            assert!(
                verify_value_lanes(&ir)
                    .iter()
                    .any(|error| matches!(error, ValueLaneError::HyloValueInNumericOp { .. })),
                "dynamic lane entered arithmetic: {ir:?}"
            );
        }
    }

    #[test]
    fn numeric_index_rejects_a_hylo_value_array_handle() {
        let ir = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Index {
                        target: Box::new(P2IrExpr::HyloArray {
                            elements: vec![],
                            capacity: None,
                            capacity_expr: None,
                        }),
                        index: Box::new(P2IrExpr::Const(0.0)),
                    },
                }],
            ),
            vec![],
        );

        assert!(
            verify_value_lanes(&ir)
                .iter()
                .any(|error| matches!(error, ValueLaneError::HyloValueInHandleOp { .. }))
        );
    }

    #[test]
    fn same_value_accepts_a_property_key_from_a_hylo_array() {
        let ir = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::DynSameValue,
                        args: vec![
                            P2IrExpr::HyloIndex {
                                target: Box::new(P2IrExpr::HyloArray {
                                    elements: vec![P2IrExpr::Intrinsic {
                                        intrinsic: P2IrIntrinsic::DynBoxTag,
                                        args: vec![P2IrExpr::Tag("name".to_string())],
                                    }],
                                    capacity: None,
                                    capacity_expr: None,
                                }),
                                index: Box::new(P2IrExpr::Const(0.0)),
                            },
                            P2IrExpr::Intrinsic {
                                intrinsic: P2IrIntrinsic::DynBoxTag,
                                args: vec![P2IrExpr::Tag("name".to_string())],
                            },
                        ],
                    },
                }],
            ),
            vec![],
        );

        let errors = verify_value_lanes(&ir);
        assert!(errors.is_empty(), "{errors:?}");
    }

    #[test]
    fn mutable_capture_cells_have_a_distinct_typed_lane() {
        let valid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![
                    P2IrStmt::Let {
                        name: "boxed".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynBoxNumber,
                            args: vec![P2IrExpr::Const(1.0)],
                        },
                    },
                    P2IrStmt::Let {
                        name: "cell".to_string(),
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynCellCreate,
                            args: vec![P2IrExpr::Local("boxed".to_string())],
                        },
                    },
                    P2IrStmt::Return {
                        value: P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynCellGet,
                            args: vec![P2IrExpr::Local("cell".to_string())],
                        },
                    },
                ],
            ),
            vec![],
        );
        assert!(verify_value_lanes(&valid).is_empty());

        let invalid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::DynCellGet,
                        args: vec![P2IrExpr::Intrinsic {
                            intrinsic: P2IrIntrinsic::DynBoxNumber,
                            args: vec![P2IrExpr::Const(1.0)],
                        }],
                    },
                }],
            ),
            vec![],
        );
        assert!(verify_value_lanes(&invalid).iter().any(|error| matches!(
            error,
            ValueLaneError::HyloValueInHandleOp { op, .. } if op == "DynCellGet.cell"
        )));
    }

    #[test]
    fn lexical_environment_intrinsics_require_the_hidden_environment_lane() {
        let valid = make_ir(
            make_func(
                "closure",
                vec!["__hylo_environment"],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::DynEnvCell,
                        args: vec![
                            P2IrExpr::Local("__hylo_environment".to_string()),
                            P2IrExpr::Const(0.0),
                        ],
                    },
                }],
            ),
            vec![],
        );
        assert!(verify_value_lanes(&valid).is_empty());

        let invalid = make_ir(
            make_func(
                "entry",
                vec![],
                vec![P2IrStmt::Return {
                    value: P2IrExpr::Intrinsic {
                        intrinsic: P2IrIntrinsic::DynEnvCell,
                        args: vec![
                            P2IrExpr::Intrinsic {
                                intrinsic: P2IrIntrinsic::DynBoxNumber,
                                args: vec![P2IrExpr::Const(1.0)],
                            },
                            P2IrExpr::Const(0.0),
                        ],
                    },
                }],
            ),
            vec![],
        );
        assert!(verify_value_lanes(&invalid).iter().any(|error| matches!(
            error,
            ValueLaneError::HyloValueInHandleOp { op, .. }
                if op == "DynEnvCell.environment"
        )));
    }
}
