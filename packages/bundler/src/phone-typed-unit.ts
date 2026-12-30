import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** Emits a separate typed startup unit and the fixed phone kit's app entry. */
export function phoneTypedUnit(
  folder: string,
  script: string,
  workers: number,
  hermes: string,
  emit: (args: readonly string[]) => void,
): readonly [startup: string, entry: string] {
  const from = join(folder, "typed-startup.ts");
  const typed = join(folder, "typed-startup.c");
  writeFileSync(from, script);
  emit([
    "-typed",
    // The old release compiler parses its Flow prelude as TypeScript. The
    // numeric TypeScript syntax shared with Flow still works in typed mode.
    ...(hermes.startsWith("859a8cef") ? [] : ["-parse-ts"]),
    "-O",
    "-Xes6-block-scoping",
    "-emit-c",
    "-exported-unit=typed_startup",
    from,
    "-o",
    typed,
  ]);

  const entry = join(folder, "typed-entry.c");
  // A release kit's main already starts its externs unit and then sh_export_app.
  // Reuse the page's unit and metadata to avoid reserving another VM unit slot.
  writeFileSync(
    entry,
    `#include <hermes/VM/static_h.h>
#include <stdatomic.h>

// Count reserved index zero, the kit externs, the page, and typed startup.
_Static_assert(sizeof(((SHRuntime *)0)->units) / sizeof(SHUnit *) >= ${workers + 4},
    "This Hermes kit has too few unit slots for typed startup and these workers");

SHUnit *sh_export_page(void);
SHUnit *sh_export_typed_startup(void);

typedef SHLegacyValue (*PageMain)(SHRuntime *);
static _Atomic(PageMain) pageMain;

static SHLegacyValue startApp(SHRuntime *shr) {
  SHLocals locals = {0};
  SHLegacyValue *frame = _sh_enter(shr, &locals, 0);
  locals.unit = ((SHNativeJSFunction *)_sh_ljs_get_pointer(
      *_sh_stackframe_CalleeClosureOrCB_ptr(frame)))->unit;
  SHLegacyValue result;
  bool ok = _sh_unit_init_guarded(shr, sh_export_typed_startup, &result);
  _sh_leave(shr, &locals, frame);
  if (!ok) _sh_throw(shr, result);
  return atomic_load_explicit(&pageMain, memory_order_relaxed)(shr);
}

SHUnit *sh_export_app(void) {
  SHUnit *page = sh_export_page();
  // The generated creator always supplies the same page entry function.
  atomic_store_explicit(&pageMain, page->unit_main, memory_order_relaxed);
  page->unit_main = startApp;
  return page;
}
`,
  );
  return [typed, entry];
}
