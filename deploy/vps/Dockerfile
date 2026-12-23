# The deploy kit: everything the VPS needs to run a release, and nothing else —
# no source. Published by release.yml as ghcr.io/sofinwave/llm-hub-deploy with
# the same tag as the app images, so `vps:deploy -- vX.Y.Z` gets that release's
# images AND that release's compose file and tasks. The host extracts /kit with
# `docker create` + `docker cp`; the image is never run.
#
# deploy/vps/check-kit.sh proves the list below is complete.

# scratch has no shell to write VERSION with. On the build platform: the kit
# is the same for every architecture.
FROM --platform=$BUILDPLATFORM busybox:1.37.0-musl AS version
# The image tag of this release's app images: the git tag (release.yml).
ARG KIT_VERSION
RUN test -n "$KIT_VERSION" && echo "$KIT_VERSION" > /VERSION

FROM scratch
COPY --from=version /VERSION /kit/VERSION
COPY deploy/compose.yml /kit/docker-compose.yml
COPY deploy/backup.sh deploy/vps/mise.toml deploy/vps/edge-site.caddy deploy/vps/.infisical.json /kit/
COPY deploy/vps/apps/hub/.env.example /kit/apps/hub/.env.example
# The env tooling vps:env:pull and vps:env:check run (no push on the host).
COPY tools/env/lib.sh tools/env/pull tools/env/check tools/env/vps-values /kit/tools/env/
COPY tools/deploy/vps.sh /kit/tools/deploy/vps.sh
COPY mise/tasks/vps/ /kit/mise/tasks/vps/
# `docker create` refuses an image without a command; nothing ever starts it.
CMD ["/kit"]
