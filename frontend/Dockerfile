# 1. Build the React app into static files.
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# Vite bakes VITE_* values into the bundle at build time (docker-compose.yml passes them
# from the root .env). Only public values belong here: never service_role or GEMINI_API_KEY.
ARG VITE_API_URL=http://localhost:8000
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ENV VITE_API_URL=$VITE_API_URL VITE_SUPABASE_URL=$VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
RUN npm run build

# The Chrome extension for this site (AB#666), served at /task-hub-extension.zip: the same files as
# ../extension, with this site's addresses built in. "extension" is a second build context, given by
# docker-compose.yml, compose.prod.yaml and CI (additional_contexts / build-contexts).
COPY --from=extension . /extension
# Where the dashboard is: the address in the browser (http://localhost:3000 on a developer's computer).
ARG DASHBOARD_URL=http://localhost:3000
RUN node /extension/scripts/package.mjs --api "$VITE_API_URL/api" --dashboard "$DASHBOARD_URL" --out dist/task-hub-extension.zip

# 2. Serve them with nginx as a non-root user, on port 3000 like before.
FROM nginxinc/nginx-unprivileged:1.31-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 3000
