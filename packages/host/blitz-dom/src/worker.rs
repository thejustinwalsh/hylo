//! Replays the image-free portion of the shared-device overlay on a worker.
//! Vello renders, uploads, and submits command buffers on the host thread.

use std::{
    io,
    sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel},
    thread::{Builder, JoinHandle},
};

use anyrender::{Paint, Scene, filters::FilterEffect, recording::RenderCommand};

use crate::{net::Net, renderer::Painter};

pub(crate) struct PreparedPaint {
    pub revision: u64,
    pub painter: Painter,
    /// False when replay panicked. The caller must replace the painter in that case.
    pub prepared: bool,
}

struct Job {
    revision: u64,
    painter: Painter,
    scene: Scene,
}

pub(crate) struct PaintWorker {
    send: Option<SyncSender<Job>>,
    ready: Receiver<PreparedPaint>,
    thread: Option<JoinHandle<()>>,
    pending: bool,
}

impl PaintWorker {
    pub(crate) fn new() -> io::Result<Self> {
        let (send, jobs) = sync_channel::<Job>(1);
        let (done, ready) = sync_channel(1);
        let thread = Builder::new().name("hylo-hud".into()).spawn(move || {
            let mut net = Net::default();
            while let Ok(Job { revision, mut painter, scene }) = jobs.recv() {
                let prepared = net.catch(|| painter.prepare_replay(&scene)).is_some();
                // The host keeps the receiver alive until the thread has joined. Since only one
                // result may be pending, this send has room without waiting for the host.
                if done.send(PreparedPaint { revision, painter, prepared }).is_err() {
                    break;
                }
            }
        })?;
        Ok(Self { send: Some(send), ready, thread: Some(thread), pending: false })
    }

    /// Move the painter out of its host slot until preparation is collected. The slot is kept
    /// intact if there is no job to send or the scene needs original host-thread replay.
    pub(crate) fn try_prepare(
        &mut self,
        revision: u64,
        painter: &mut Option<Painter>,
        scene: &Scene,
    ) -> bool {
        let (Some(send), Some(value)) = (&self.send, painter.as_mut()) else { return false };
        if self.pending || !can_replay(scene) {
            return false;
        }
        // Shrinking can dispose of GPU resources and invalidate their caches.
        value.free_textures(scene);
        let scene = scene.clone();
        let job = Job { revision, painter: painter.take().unwrap(), scene };
        if let Err(TrySendError::Full(job) | TrySendError::Disconnected(job)) = send.try_send(job) {
            *painter = Some(job.painter);
            return false;
        }
        self.pending = true;
        true
    }

    pub(crate) fn take_ready(&mut self) -> Option<PreparedPaint> {
        use std::sync::mpsc::TryRecvError;

        match self.ready.try_recv() {
            Ok(result) => {
                self.pending = false;
                Some(result)
            }
            Err(TryRecvError::Disconnected) => {
                self.pending = false;
                None
            }
            Err(TryRecvError::Empty) => None,
        }
    }

    /// Finish the one outstanding job when the host needs its painter back this frame.
    pub(crate) fn finish(&mut self) -> Option<PreparedPaint> {
        if !std::mem::take(&mut self.pending) {
            return None;
        }
        self.ready.recv().ok()
    }
}

impl Drop for PaintWorker {
    fn drop(&mut self) {
        self.send.take();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        // The result slot is dropped here on the host, including its painter and GPU handles.
    }
}

fn can_replay(scene: &Scene) -> bool {
    fn paint(brush: &Paint) -> bool {
        // Image brushes may upload in ImageManager. Patterns can contain image brushes.
        matches!(brush, Paint::Solid(_) | Paint::Gradient(_))
    }

    scene.commands.iter().all(|command| match command {
        RenderCommand::PushLayer(layer) => {
            layer.backdrop_filter.is_none()
                && layer.filter.as_ref().is_none_or(|filter| {
                    let [node] = filter.nodes() else { return false };
                    match &node.effect {
                        FilterEffect::GaussianBlur(_)
                        | FilterEffect::Offset(_)
                        | FilterEffect::Flood(_) => true,
                        FilterEffect::DropShadow(shadow) => {
                            shadow.std_deviation_x == shadow.std_deviation_y
                        }
                        _ => false,
                    }
                })
        }
        RenderCommand::Stroke(stroke) => paint(&stroke.brush),
        RenderCommand::Fill(fill) => paint(&fill.brush),
        RenderCommand::GlyphRun(run) => paint(&run.brush),
        RenderCommand::PushClipLayer(_)
        | RenderCommand::PushMaskLayer(_)
        | RenderCommand::PopLayer
        | RenderCommand::BoxShadow(_) => true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyrender::{
        Filter, PaintScene,
        filters::{EdgeMode, blur::GaussianBlurFilter},
    };
    use peniko::{
        BlendMode, Blob, Fill, ImageAlphaType, ImageBrush, ImageData, ImageFormat, ImageSampler,
        kurbo::{Affine, Rect},
    };
    use std::sync::Arc;

    #[test]
    fn image_and_backdrop_replay_stay_on_the_host() {
        let mut scene = Scene::new();
        let brush = ImageBrush {
            image: ImageData {
                data: Blob::from(vec![255; 4]),
                format: ImageFormat::Rgba8,
                alpha_type: ImageAlphaType::Alpha,
                width: 1,
                height: 1,
            },
            sampler: ImageSampler::default(),
        };
        scene.draw_image(brush.as_ref(), Affine::IDENTITY);
        assert!(!can_replay(&scene));

        let mut scene = Scene::new();
        let clip = Rect::new(0., 0., 20., 20.);
        let effect = FilterEffect::GaussianBlur(GaussianBlurFilter {
            std_deviation_x: 3.,
            std_deviation_y: 3.,
            edge_mode: EdgeMode::None,
        });
        let blur = Arc::new(Filter::linear_list([effect], clip));
        scene.push_layer(
            Fill::NonZero,
            BlendMode::default(),
            1.,
            Affine::IDENTITY,
            &clip,
            None,
            Some(blur),
        );
        scene.pop_layer();
        assert!(!can_replay(&scene));
    }
}
