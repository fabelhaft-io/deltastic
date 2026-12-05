# deltastic as a static site: unprivileged nginx serving the production build on port 8080.
#
#   docker build -t deltastic .
#   docker run --rm -p 8080:8080 deltastic      # then open http://localhost:8080/
#
# The build stage runs on the build machine's platform: its output is the same static files for every image
# platform, so a multi-platform image doesn't build the app under emulation.

FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:stable-alpine
COPY docker/default.conf /etc/nginx/conf.d/default.conf
COPY docker/headers.conf /etc/nginx/snippets/deltastic-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
