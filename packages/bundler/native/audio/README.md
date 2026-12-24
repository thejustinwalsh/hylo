# The audio binding for Linux

`Cargo.lock` pins the crates of [node-web-audio-api](https://github.com/ircam-ismm/node-web-audio-api) for the build in [build.sh](../build.sh). The project publishes no lock file. Its published Linux binary needs glibc 2.35, and the Steam Runtime 3 has 2.31, so the Linux platform packages carry a build from the same source, made in the Steam Runtime SDK.

The build uses the default features, so the binding plays through ALSA. The published binary also links PipeWire and JACK, which the SDK's older PipeWire headers cannot build.

To update: change `AUDIO_SOURCE_COMMIT` and its hash in [versions.sh](../versions.sh), run `cargo generate-lockfile` in that source and copy the file here.
