// Properties of elements that only read and write an attribute.
type Reflected = {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: unknown): void;
  removeAttribute(name: string): void;
};

const texts = { lang: "lang", dir: "dir", accessKey: "accesskey", slot: "slot", nonce: "nonce" };
const hints = { inputMode: "inputmode", enterKeyHint: "enterkeyhint" };
const aria =
  "Atomic AutoComplete Busy Checked ColCount ColIndex ColSpan Current Description Disabled Expanded HasPopup Hidden KeyShortcuts Label Level Live Modal MultiLine MultiSelectable Orientation Placeholder PosInSet Pressed ReadOnly Required RoleDescription RowCount RowIndex RowSpan Selected SetSize Sort ValueMax ValueMin ValueNow ValueText";

export function reflectAttributes(prototype: object): void {
  const define = (name: string, get: (this: Reflected) => unknown, set: (this: Reflected, value: unknown) => void) =>
    Object.defineProperty(prototype, name, { get, set, configurable: true });
  for (const [name, attribute] of Object.entries({ ...texts, ...hints }))
    define(
      name,
      function () {
        return this.getAttribute(attribute) ?? "";
      },
      function (value) {
        this.setAttribute(attribute, value);
      },
    );
  const nullable = aria.split(" ").map((name) => [`aria${name}`, `aria-${name.toLowerCase()}`]);
  for (const [name, attribute] of [["role", "role"], ...nullable] as [string, string][])
    define(
      name,
      function () {
        return this.getAttribute(attribute);
      },
      function (value) {
        if (value == null) this.removeAttribute(attribute);
        else this.setAttribute(attribute, value);
      },
    );
  for (const [name, otherwise] of [["draggable", false], ["spellcheck", true]] as const)
    define(
      name,
      function () {
        const value = this.getAttribute(name);
        return value === "true" || (value !== "false" && otherwise);
      },
      function (value) {
        this.setAttribute(name, Boolean(value));
      },
    );
}
