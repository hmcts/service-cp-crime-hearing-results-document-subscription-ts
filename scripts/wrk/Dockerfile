# The load generator for scripts/benchmark.sh: docker build -t bench-wrk scripts/wrk
# wrk 4.2 with LuaJIT, from Alpine's packages; the Lua scripts are mounted at /scripts.
FROM alpine:3.22
RUN apk add --no-cache wrk
ENTRYPOINT ["wrk"]
