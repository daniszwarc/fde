# node:sqlite is still experimental, so the Node version is pinned exactly (also in .nvmrc and package.json).
# No build step and no runtime dependencies: Node runs the TypeScript directly.
FROM node:26.13.1-alpine3.24

ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY src ./src

# data/ (jobs.db, raw/, companies.json) is a mounted volume, owned by the unprivileged node user (uid 1000).
USER node
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "src/cli.ts"]
CMD ["run"]
