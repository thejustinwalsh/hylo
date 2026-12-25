// CSS that `run.sh --check-api` asks of Chrome and of the style engine.
const selectors = `
  active any-link autofill backdrop before after checked default defined dir(ltr) disabled empty
  enabled first-child first-of-type focus focus-visible focus-within fullscreen has(a) host
  hover in-range indeterminate invalid is(a) lang(en) last-child last-of-type link not(a)
  nth-child(2) nth-child(2_of_.a) nth-last-child(2) nth-last-of-type(1) nth-of-type(1)
  only-child only-of-type open optional out-of-range picture-in-picture placeholder-shown
  popover-open modal read-only read-write required root scope state(x) target target-within
  user-invalid user-valid valid visited where(a) -webkit-any(a) -webkit-any-link
  -webkit-autofill -webkit-full-screen active-view-transition active-view-transition-type(a)
  paused playing muted seeking buffering stalled volume-locked target-current host(a)
  host-context(a) heading
`.trim().split(/\s+/).map((s) => "selector(:" + s.replaceAll("_", " ") + ")");
const parts = `
  after before backdrop cue details-content file-selector-button first-letter first-line
  grammar-error highlight(x) marker part(x) picker(select) picker-icon checkmark placeholder
  scroll-button(down) scroll-marker scroll-marker-group column selection slotted(a)
  spelling-error target-text view-transition view-transition-group(a)
  view-transition-image-pair(a) view-transition-new(a) view-transition-old(a) search-text
  -webkit-scrollbar -webkit-scrollbar-thumb -webkit-scrollbar-track -webkit-scrollbar-button
  -webkit-scrollbar-corner -webkit-scrollbar-track-piece -webkit-resizer
  -webkit-file-upload-button -webkit-input-placeholder -webkit-slider-thumb
  -webkit-slider-runnable-track -webkit-progress-bar -webkit-progress-value
  -webkit-progress-inner-element -webkit-meter-bar -webkit-meter-inner-element
  -webkit-meter-optimum-value -webkit-meter-suboptimum-value -webkit-meter-even-less-good-value
  -webkit-search-cancel-button -webkit-search-decoration -webkit-search-results-button
  -webkit-inner-spin-button -webkit-outer-spin-button -webkit-clear-button
  -webkit-calendar-picker-indicator -webkit-color-swatch -webkit-color-swatch-wrapper
  -webkit-date-and-time-value -webkit-datetime-edit -webkit-details-marker
  -webkit-textfield-decoration-container -webkit-validation-bubble -webkit-media-controls
`.trim().split(/\s+/).map((s) => "selector(::" + s + ")");
const units = `
  px em rem ex rex ch rch ic ric cap rcap lh rlh vw svw lvw dvw vh svh lvh dvh vi svi lvi dvi vb
  svb lvb dvb vmin svmin lvmin dvmin vmax svmax lvmax dvmax cqw cqh cqi cqb cqmin cqmax cm mm q
  in pt pc
`.trim().split(/\s+/).map((u) => `(width: 1${u})`);
const values = `
  width: calc(1px + 2%)
  width: min(1px, 2%)
  width: max(1px, 2%)
  width: clamp(1px, 2%, 3px)
  width: round(up, 1.5px, 1px)
  width: mod(5px, 2px)
  width: rem(5px, 2px)
  width: calc(1px * sin(1))
  width: calc(1px * atan2(1, 2))
  width: calc(1px * pow(2, 2))
  width: calc(1px * sqrt(2))
  width: hypot(1px, 2px)
  width: calc(1px * log(2))
  width: calc(1px * exp(2))
  width: abs(-1px)
  width: calc(1px * sign(1))
  width: calc(1px * pi)
  width: calc(1px * infinity)
  width: fit-content
  width: min-content
  width: fit-content(10px)
  width: calc-size(auto, size)
  width: anchor-size(width)
  width: progress(1, 0, 2)
  width: calc(1px * progress(1, 0, 2))
  width: calc(1px * sibling-index())
  width: calc(1px * sibling-count())
  width: env(safe-area-inset-top)
  width: var(--a)
  width: attr(data-w px)
  width: attr(data-w type(<length>))
  width: if(style(--a: b): 1px; else: 2px)
  width: --f(1px)
  width: random(1px, 2px)
  left: anchor(left)
  color: rgb(1 2 3 / 4%)
  color: hsl(1 2% 3%)
  color: hwb(1 2% 3%)
  color: lab(1% 2 3)
  color: lch(1% 2 3)
  color: oklab(1% 2 3)
  color: oklch(1% 2 3)
  color: color(display-p3 1 1 1)
  color: color(srgb-linear 1 1 1)
  color: color(rec2020 1 1 1)
  color: color(xyz 1 1 1)
  color: color-mix(in oklch, red, blue)
  color: color-mix(in oklch longer hue, red 10%, blue)
  color: rgb(from red r g b / 50%)
  color: oklch(from red l c h)
  color: light-dark(red, blue)
  color: contrast-color(red)
  color: AccentColor
  color: Canvas
  color: ButtonFace
  color: -webkit-link
  color: transparent
  background: linear-gradient(red, blue)
  background: linear-gradient(in oklch, red, blue)
  background: linear-gradient(red 10% 20%, 30%, blue)
  background: radial-gradient(circle at top, red, blue)
  background: conic-gradient(from 1deg, red, blue)
  background: repeating-linear-gradient(red, blue 10px)
  background: repeating-radial-gradient(red, blue 10px)
  background: repeating-conic-gradient(red, blue 10deg)
  background: -webkit-linear-gradient(top, red, blue)
  background: -webkit-radial-gradient(red, blue)
  background: -webkit-gradient(linear, 0 0, 0 100%, from(red), to(blue))
  background: -webkit-repeating-linear-gradient(red, blue)
  background: image-set("a.png" 1x)
  background: -webkit-image-set(url(a.png) 1x)
  background: cross-fade(url(a.png), url(b.png), 50%)
  background: -webkit-cross-fade(url(a.png), url(b.png), 50%)
  background: paint(x)
  background: url(a.png) center / cover no-repeat
  background: element(#a)
  background-position-x: right 10px
  background-position: right 10px bottom 5px
  background-repeat: round space
  filter: blur(1px) brightness(1) contrast(1) drop-shadow(1px 1px red) grayscale(1) hue-rotate(1deg) invert(1) opacity(1) saturate(1) sepia(1)
  filter: url(#a)
  backdrop-filter: blur(1px)
  backdrop-filter: url(#a)
  clip-path: circle(1px at 2px 3px)
  clip-path: ellipse(1px 2px)
  clip-path: inset(1px round 2px)
  clip-path: polygon(0 0, 1px 1px, 0 1px)
  clip-path: path("M0 0L1 1")
  clip-path: shape(from 0 0, line to 1px 1px)
  clip-path: rect(1px 2px 3px 4px)
  clip-path: xywh(1px 2px 3px 4px)
  clip-path: url(#a)
  clip-path: margin-box
  transform: matrix(1,0,0,1,0,0) translate(1px) scale(1) rotate(1deg) skew(1deg)
  transform: matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1)
  transform: perspective(1px) rotateX(1deg) translateZ(1px)
  translate: 1px 2px 3px
  scale: 1 2 3
  rotate: x 1deg
  rotate: 1 1 1 1deg
  transition-timing-function: linear(0, 0.5 20%, 1)
  transition-timing-function: steps(2, jump-both)
  transition: width 1s allow-discrete
  transition: --a 1s
  animation: 1s ease a both
  animation: a 1s scroll()
  animation-timeline: view()
  grid-template-columns: repeat(auto-fit, minmax(1px, 1fr))
  grid-template-columns: [a] 1px [b]
  grid-template-columns: fit-content(1px)
  grid-template: "a b" 1px / 1fr 1fr
  grid-area: 1 / span 2
  display: grid-lanes
  display: inline flow-root
  display: block flex
  display: contents
  display: table-cell
  display: -webkit-box
  display: -webkit-flex
  display: -webkit-inline-flex
  content: "a" counter(b) counters(a, ".") attr(x) open-quote
  content: url(a.png) / "alt"
  content: linear-gradient(red, blue)
  counter-reset: reversed(a)
  list-style-type: "x"
  list-style-type: symbols("a")
  list-style-type: lower-greek
  list-style-type: cjk-decimal
  list-style-type: disclosure-open
  font-weight: 350
  font-stretch: 80%
  font-style: oblique 10deg
  font-variation-settings: "wght" 1
  font-feature-settings: "liga" 0
  font-size-adjust: 0.5
  font-variant-alternates: styleset(a)
  font-variant-ligatures: no-common-ligatures
  font-variant-numeric: tabular-nums
  font-variant-east-asian: jis78
  font-variant-position: sub
  font-kerning: none
  font-optical-sizing: none
  font-synthesis: none
  font-palette: dark
  line-height: 1.5
  line-clamp: 2
  -webkit-line-clamp: 2
  text-decoration: underline wavy red 2px
  text-decoration: underline dotted
  text-decoration-thickness: from-font
  text-underline-offset: 2px
  text-shadow: 1px 1px 1px red, 2px 2px blue
  text-indent: 1em hanging each-line
  text-align: match-parent
  text-align-last: center
  text-justify: inter-word
  text-overflow: "x"
  text-wrap: pretty
  text-wrap: stable
  text-emphasis: dot red
  text-box: trim-both cap alphabetic
  tab-size: 2
  tab-size: 2px
  white-space: break-spaces
  white-space: preserve nowrap
  word-break: auto-phrase
  hyphens: auto
  hyphenate-character: "x"
  hyphenate-limit-chars: 1 2 3
  vertical-align: 10%
  vertical-align: text-top
  initial-letter: 2
  box-shadow: inset 1px 1px 1px 1px red
  border-radius: 1px 2px / 3px
  corner-shape: squircle
  corner-shape: superellipse(2)
  border-image: url(a.png) 1 round
  border-image: linear-gradient(red, blue) 1
  outline: auto
  outline-offset: 1px
  mask: linear-gradient(red, blue)
  mask: url(a.svg) center / contain no-repeat
  mask-composite: exclude
  mask-border: url(a.png) 1
  -webkit-mask-box-image: url(a.png) 1
  mask-mode: luminance
  overflow: clip
  overflow-clip-margin: 1px
  overflow-clip-margin: content-box 1px
  overflow: overlay
  scrollbar-width: thin
  scrollbar-color: red blue
  scrollbar-gutter: stable
  overscroll-behavior: contain
  object-fit: scale-down
  object-position: right 1px top 1px
  aspect-ratio: auto 1 / 2
  mix-blend-mode: plus-lighter
  background-blend-mode: multiply
  isolation: isolate
  will-change: transform
  contain: strict
  contain: inline-size
  container: a / inline-size
  container-type: scroll-state
  cursor: url(a.png) 1 1, auto
  cursor: -webkit-grab
  cursor: zoom-in
  caret-color: red
  user-select: none
  -webkit-user-select: none
  touch-action: pan-x pinch-zoom
  pointer-events: none
  zoom: 1.5
  zoom: 50%
  position: -webkit-sticky
  position: sticky
  inset: 1px 2px
  inset-area: top
  float: inline-start
  float: footnote
  clear: inline-end
  columns: 2 10px
  column-span: all
  offset-path: path("M0 0L1 1")
  offset-path: ray(45deg)
  offset-path: circle(1px)
  shape-outside: circle(1px)
  stroke-dasharray: 1 2
  d: path("M0 0")
  r: 1px
  fill: url(#a)
  image-rendering: pixelated
  image-rendering: crisp-edges
  image-rendering: -webkit-optimize-contrast
  unicode-bidi: plaintext
  direction: rtl
  quotes: "a" "b"
  quotes: auto
  all: unset
  color: revert-layer
  color: revert
  visibility: collapse
  opacity: 50%
  z-index: 1
  order: 1
  flex: 1 1 auto
  flex-wrap: balance
  gap: 1px 2px
  place-content: center
  align-items: safe center
  align-items: last baseline
  justify-items: legacy center
  reading-flow: flex-visual
  interpolate-size: allow-keywords
`.trim().split(/\n\s*/).map((v) => `(${v})`);
export const conditions = [...selectors, ...parts, ...units, ...values];
export const rules = `
  @media (width > 1px) {}
  @supports (color: red) {}
  @layer a;
  @layer a {}
  @namespace url(a);
  @font-face {}
  @font-palette-values --a {}
  @font-feature-values a {}
  @keyframes a {}
  @-webkit-keyframes a {}
  @counter-style a { system: cyclic; symbols: x }
  @page {}
  @property --a { syntax: "*"; inherits: true }
  @container (width > 1px) {}
  @container a (width > 1px) {}
  @container style(--a: b) {}
  @container scroll-state(stuck: top) {}
  @scope (a) to (b) {}
  @starting-style {}
  @view-transition { navigation: auto }
  @position-try --a {}
  @function --a() { result: 1px }
  a { b { color: red } }
  a { &:hover {} }
  a { @media (width > 1px) { color: red } }
  @media screen { @media print {} }
  @custom-media --a (width > 1px);
`.trim().split(/\n\s*/);
