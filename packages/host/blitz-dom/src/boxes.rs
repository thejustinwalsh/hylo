//! Where an element is in the window: its box, and what the transforms do to it.
use peniko::kurbo::{Affine, Vec2};
use blitz_dom::{BaseDocument, NodeId};

/// The border box in CSS pixels of the window without any transform, as x, y, width and height,
/// and then the matrix that takes such a place to where it is painted, as in `matrix()`.
pub fn place(doc: &BaseDocument, id: NodeId, scale: f64) -> Option<[f64; 10]> {
    let node = doc.get_node(id)?;
    let rect = doc.get_client_bounding_rect(id)?;
    let mut at = Vec2::new(rect.x, rect.y);
    // Text and what is in it have no box and no transform. They are in the box of their root.
    let boxed = match node.is_non_atomic_inline() {
        true => node.inline_root_ancestor()?,
        false => {
            // Blitz moves a box by how far its own content is scrolled.
            at += offset(node.scroll_offset());
            node
        }
    };
    // From the box to the page, with the transforms and without them.
    let (mut painted, mut plain) = (Affine::IDENTITY, Vec2::ZERO);
    let mut next = Some(boxed);
    while let Some(node) = next {
        let location = node.unrounded_layout().location;
        let location = Vec2::new(location.x as f64, location.y as f64);
        // Blitz keeps the matrix for device pixels.
        let own = node.transform().as_deref().map_or(Affine::IDENTITY, |matrix| {
            let [a, b, c, d, x, y] = matrix.as_coeffs();
            Affine::new([a, b, c, d, x / scale, y / scale])
        });
        painted = Affine::translate(location) * own * painted;
        plain += location;
        next = node.containing_block().and_then(|id| doc.get_node(id));
        if let Some(around) = next {
            let scrolled = offset(around.scroll_offset());
            painted = Affine::translate(-scrolled) * painted;
            plain -= scrolled;
        }
    }
    // The box can be a part of a pixel off from this sum, so only the difference counts. The
    // page's own scroll is in the box, and not in the sum.
    let page = match node.is_viewport_anchored() {
        true => Vec2::ZERO,
        false => offset(&doc.viewport_scroll()),
    };
    let matrix = Affine::translate(-page) * painted * Affine::translate(page - plain);
    let [a, b, c, d, x, y] = matrix.as_coeffs();
    Some([at.x, at.y, rect.width, rect.height, a, b, c, d, x, y])
}

fn offset(point: &blitz_dom::Point<f64>) -> Vec2 {
    Vec2::new(point.x, point.y)
}
