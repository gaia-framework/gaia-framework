ARG WEB=gaia-debug:web
FROM ${WEB}
USER root
RUN npm install --prefix /opt/web --no-audit --no-fund --ignore-scripts \
    react@19.3.1 react-dom@19.3.1 react-icons@5.7.0 diff@9.0.0 \
    decode-named-character-reference@1.3.0 hast-util-to-jsx-runtime@2.3.6 parse5@8.1.1 \
    remark-gfm@4.0.1 remark-parse@11.0.0 remark-rehype@11.1.2 unified@11.0.5 \
    @codemirror/commands@6.11.2 @codemirror/lang-css@6.3.1 @codemirror/lang-html@6.4.12 \
    @codemirror/lang-javascript@6.2.5 @codemirror/lang-json@6.0.2 @codemirror/lang-yaml@6.1.4 \
    @codemirror/language@6.13.1 @codemirror/state@6.7.6 @codemirror/view@6.43.15 @lezer/highlight@1.2.5 \
    @xterm/addon-fit@0.11.0 @xterm/xterm@6.0.0
COPY projects.json /opt/web/
USER node
