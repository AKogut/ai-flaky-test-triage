# The image GitHub Codespaces runs this repository in. devcontainer.json says how.
#
# Microsoft's Dev Containers image for Node 26 on Debian 12, pinned by digest as the
# actions in .github/workflows are. The digest is the 5.2.7-26-bookworm build: Node
# 26.13.1, published on 2026-11-20, the newest that was two weeks old when this was
# written.
#
# The tag beside it is the floating `26-bookworm`, which that build is until the next
# one replaces it. Docker ignores a tag next to a digest; it is there for Dependabot, which
# follows it. A versioned tag would mislead it: Dependabot reads `5.2.6-24` as one
# version number, and `5.2.7-26`, which is Node 26, as the next one.
#
# A Dockerfile rather than an `image` line in devcontainer.json, so that Dependabot
# sees it at all: its `docker` updater reads Dockerfiles, and its `devcontainers`
# updater only updates Features, of which this configuration has none.
FROM mcr.microsoft.com/devcontainers/javascript-node:26-bookworm@sha256:001e44cb39fceaafcd8ee3cca2e0005399a78694b26e7682acf9dece827ea7e6
