FROM node:22-alpine AS build
WORKDIR /app
COPY . .
RUN npm ci && \
    find . -name '*.map' -printf '%p\n' | xargs -d '\n' rm

FROM ubuntu:26.04
RUN source /etc/os-release && echo "$VERSION_ID"
COPY --from=build /app /app
