//! Adapt Blitz's existing geometry to quadratic outlines. Keep the original
//! coordinate system so that placement, stroke width and fill rules survive.
use std::sync::Arc;

use anyrender::{
    AntiAliasing, Paint,
    recording::{FillCommand, StrokeCommand},
};
use peniko::{
    Fill,
    kurbo::{self, Affine, BezPath, CubicBez, PathEl, Point},
};

use super::Item;

// A dense outline can put every curve into a single shader band. Let Vello
// handle complex drawings rather than submitting unbounded per-pixel work.
const MAX_CURVES: usize = 256;
// Keep coordinates in a range where f32 can distinguish subpixel edges.
const MAX_COORD: f64 = 65536.;

pub(super) fn curves(path: &BezPath, tolerance: f64) -> Option<Arc<[[f32; 6]]>> {
    if !(tolerance.is_finite() && tolerance > 0.) || path.elements().len() > 2 * MAX_CURVES {
        return None;
    }
    let mut out = Vec::with_capacity(path.elements().len());
    let mut push = |p: Point, q: Point, r: Point| {
        let curve = [p.x, p.y, q.x, q.y, r.x, r.y].map(|v| v as f32);
        if out.len() == MAX_CURVES || !curve.iter().all(|v| v.abs() <= MAX_COORD as f32) {
            return None;
        }
        out.push(curve);
        Some(())
    };

    let mut elements = path.iter();
    let Some(first) = elements.next() else {
        return Some(Arc::from([]));
    };
    let PathEl::MoveTo(mut start) = first else {
        return None;
    };
    let mut point = start;
    // A fill closes *each* contour, including the last one even without Z.
    for el in elements.chain([PathEl::ClosePath]) {
        let end = match el {
            PathEl::MoveTo(next) => {
                if point != start {
                    push(point, point.midpoint(start), start)?;
                }
                start = next;
                next
            }
            PathEl::LineTo(_) | PathEl::ClosePath => {
                let next = if let PathEl::LineTo(next) = el {
                    next
                } else {
                    start
                };
                if point != next {
                    push(point, point.midpoint(next), next)?;
                }
                next
            }
            PathEl::QuadTo(ctrl, next) => {
                push(point, ctrl, next)?;
                next
            }
            PathEl::CurveTo(a, b, next) => {
                let cubic = CubicBez::new(point, a, b, next);
                for (_, _, q) in cubic.to_quads(tolerance) {
                    push(q.p0, q.p1, q.p2)?;
                }
                next
            }
        };
        point = end;
    }
    Some(out.into())
}

fn parameters(brush: &Paint, aa: AntiAliasing, transform: Affine) -> Option<([f32; 4], f64)> {
    let Paint::Solid(color) = brush else {
        return None;
    };
    if !aa.is_enabled() || !color.components.iter().all(|x| (0.0..=1.0).contains(x)) {
        return None;
    }
    // Frobenius norm bounds the maximum magnification even with shear.
    // Allow 0.05 device pixels for each of stroking and cubic conversion.
    let [a, b, c, d, tx, ty] = transform.as_coeffs();
    let scale = (a * a + b * b + c * c + d * d).sqrt();
    if !transform.is_finite()
        || scale > 256.
        || transform.determinant().abs() < 1e-6 * (scale * scale).max(1.)
        || tx.abs().max(ty.abs()) > MAX_COORD
    {
        return None;
    }
    Some((color.components, 0.05 / scale))
}

pub(super) fn fill(cmd: &FillCommand) -> Option<Item> {
    let (color, tolerance) = parameters(&cmd.brush, cmd.anti_aliasing, cmd.transform)?;
    let curves = curves(&cmd.shape, tolerance)?;
    (!curves.is_empty()).then_some(Item {
        curves,
        transform: cmd.transform,
        color,
        even_odd: cmd.fill == Fill::EvenOdd,
    })
}

pub(super) fn stroke(cmd: &StrokeCommand) -> Option<Item> {
    let (color, tolerance) = parameters(&cmd.brush, cmd.anti_aliasing, cmd.transform)?;
    let style = &cmd.style;
    // Arbitrarily small dashes could expand a short input into millions of
    // outlines before we can check the number of output curves.
    if !style.dash_pattern.is_empty()
        || !style.is_finite()
        || style.width <= 0.
        || style.width > 4096.
        || cmd.shape.elements().len() > MAX_CURVES
        || !cmd.shape.is_finite()
    {
        return None;
    }
    let bounds = cmd.shape.control_box();
    if [bounds.x0, bounds.x1, bounds.y0, bounds.y1]
        .iter()
        .any(|v| v.abs() > MAX_COORD)
    {
        return None;
    }
    // Expand in local coordinates *before* applying a nonuniform scale.
    let outline = kurbo::stroke(cmd.shape.iter(), style, &Default::default(), tolerance);
    let curves = curves(&outline, tolerance)?;
    (!curves.is_empty()).then_some(Item {
        curves,
        transform: cmd.transform,
        color,
        even_odd: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use peniko::{
        Color,
        kurbo::{Cap, Stroke},
    };

    fn solid() -> Paint {
        Paint::Solid(Color::new([1., 0.4, 0., 0.5]))
    }

    #[test]
    fn fill_closes_contours_preserving_even_odd_and_straight_alpha() {
        let mut shape = BezPath::new();
        shape.move_to((0., 0.));
        shape.line_to((16., 0.));
        shape.line_to((0., 16.));
        shape.move_to((2., 2.));
        shape.quad_to((7., 7.), (2., 8.));
        let mut cmd = FillCommand {
            shape,
            fill: Fill::EvenOdd,
            brush: solid(),
            transform: Affine::translate((2., 3.)),
            brush_transform: None,
            anti_aliasing: AntiAliasing::Enabled,
        };
        let item = fill(&cmd).unwrap();
        assert!(item.even_odd);
        assert_eq!(item.color, [1., 0.4, 0., 0.5]);
        assert_eq!(item.transform, cmd.transform);
        assert_eq!(item.curves.len(), 5);
        assert_eq!(item.curves[2], [0., 16., 0., 8., 0., 0.]);
        assert_eq!(item.curves[3], [2., 2., 7., 7., 2., 8.]);
        assert_eq!(item.curves[4], [2., 8., 2., 5., 2., 2.]);
        cmd.anti_aliasing = AntiAliasing::Disabled;
        assert!(fill(&cmd).is_none());
        cmd.anti_aliasing = AntiAliasing::Enabled;
        cmd.transform = Affine::scale(0.);
        assert!(fill(&cmd).is_none());
        cmd.transform = Affine::IDENTITY;
        cmd.brush = Paint::Gradient(peniko::Gradient::new_linear((0., 0.), (1., 1.)));
        assert!(fill(&cmd).is_none());
    }

    #[test]
    fn open_stroke_keeps_caps_and_expands_before_nonuniform_transform() {
        let mut shape = BezPath::new();
        shape.move_to((1., 1.));
        shape.line_to((4., 1.));
        let mut cmd = StrokeCommand {
            shape,
            style: Stroke::new(2.).with_caps(Cap::Square),
            brush: solid(),
            transform: Affine::scale_non_uniform(2., 3.),
            brush_transform: None,
            anti_aliasing: AntiAliasing::Enabled,
        };
        let item = stroke(&cmd).unwrap();
        assert!(!item.even_odd);
        assert_eq!(item.transform, cmd.transform);
        let mut bounds = kurbo::Rect::new(1., 1., 1., 1.);
        for q in item.curves.iter() {
            bounds = bounds.union_pt(Point::new(q[0] as f64, q[1] as f64));
        }
        assert_eq!(bounds, kurbo::Rect::new(0., 0., 5., 2.));
        cmd.style = cmd.style.with_dashes(0., [1., 1.]);
        assert!(stroke(&cmd).is_none());
    }

    #[test]
    fn cubics_subdivide_with_scale_and_never_partially_convert() {
        let mut shape = BezPath::new();
        shape.move_to((0., 0.));
        shape.curve_to((1., 20.), (20., 1.), (20., 20.));
        shape.close_path();
        let fine = curves(&shape, 0.005).unwrap();
        assert!(fine.len() > curves(&shape, 0.1).unwrap().len());
        assert!(fine.windows(2).all(|w| w[0][4..] == w[1][..2]));
        assert_eq!(fine.last().unwrap()[4..], [0., 0.]);
        assert!(curves(&shape, 1e-12).is_none());
        assert!(curves(&shape, f64::NAN).is_none());
        assert!(curves(&BezPath::new(), 0.05).unwrap().is_empty());
        shape.line_to((f64::NAN, 0.));
        assert!(curves(&shape, 0.05).is_none());
    }
}
