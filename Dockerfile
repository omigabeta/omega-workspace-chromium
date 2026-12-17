# Playwright's official image ships Chromium + every system library it needs,
# so this runs on Render's Docker deploy with nothing else to install.
# The tag MUST match the "playwright" version in package.json (1.63.0).
FROM mcr.microsoft.com/playwright:v1.63.0-jammy

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY . .

ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "server.js"]
