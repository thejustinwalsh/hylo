/** The WGSL compiler does not know this construct. The module keeps naga's library. */
export class UnsupportedWgsl extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "UnsupportedWgsl";
  }
}
