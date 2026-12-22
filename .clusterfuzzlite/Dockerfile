FROM gcr.io/oss-fuzz-base/base-builder-rust

# The base image's nightly predates the engine's minimum Rust version.
ENV RUSTUP_TOOLCHAIN=nightly-2026-12-20
RUN rustup toolchain install "$RUSTUP_TOOLCHAIN" --profile minimal --component rust-src --no-self-update

COPY . $SRC/nuot
WORKDIR $SRC/nuot
COPY .clusterfuzzlite/build.sh $SRC/build.sh
