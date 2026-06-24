# Frontend — build the Create React App bundle, then serve it with nginx.

# 1) Build stage
FROM node:20-alpine AS build
WORKDIR /app

COPY package*.json ./
RUN npm ci

# REACT_APP_* values are baked in at build time, so the backend URL must be
# passed as a build arg, e.g.:
#   docker build --build-arg REACT_APP_BACKEND_URL=https://api.example.com -t class-pluss-frontend .
ARG REACT_APP_BACKEND_URL=http://localhost:8000
ENV REACT_APP_BACKEND_URL=$REACT_APP_BACKEND_URL

COPY . .
RUN npm run build

# 2) Serve stage
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/build /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
