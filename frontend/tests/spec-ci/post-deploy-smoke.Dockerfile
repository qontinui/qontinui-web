# The browser the post-deploy smokes run in (frontend/scripts/post-deploy-smoke.sh).
# Context: this directory. A container because the host that deploys carries no
# browser and none of its system libraries.
# The versions are the ones frontend/package-lock.json installs;
# scripts/deploy-build-env.test.mjs fails when they differ.
FROM mcr.microsoft.com/playwright:v1.60.0-noble@sha256:9bd26ad900bb5e0f4dee75839e957a89ae89c2b7ab1e76050e559790e946b948
WORKDIR /smoke
RUN npm init -y >/dev/null \
    && npm install --no-audit --no-fund --save-exact @playwright/test@1.60.0 tsx@4.22.4 \
    && chown -R pwuser:pwuser /smoke
COPY *.ts ./
USER pwuser
ENTRYPOINT ["npx", "--no-install", "tsx"]
