// The functions of tagged.cpp, for print-externs.ts.
import { FFIType } from "bun:ffi";
export const tables = [
  {
    hylo_test_early: { args: [], returns: FFIType.ptr },
    hylo_test_early_slot: { args: [], returns: FFIType.ptr },
    hylo_test_late: { args: [], returns: FFIType.ptr },
    hylo_test_free: { args: [FFIType.ptr], returns: FFIType.void },
    hylo_test_free_early: { args: [], returns: FFIType.void },
  },
];
