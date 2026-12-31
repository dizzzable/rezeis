FROM scratch
COPY demo /demo
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=10s --start-period=10s --start-interval=1s --timeout=2s --retries=3 CMD ["/demo","health"]
ENTRYPOINT ["/demo"]
