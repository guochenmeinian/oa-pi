# 官方 gym 镜像加一层 libfaketime：服务进程的时钟从 FAKETIME 给的时刻开始走（compose 里设），
# 这样 updated、etag、watch channel 到期时间等都落在出题那段时间，和提示词里告诉模型的“今天”一致。
ARG BASE
FROM ${BASE}
ARG RUN_AS
USER root
RUN apt-get update && apt-get install -y --no-install-recommends libfaketime && rm -rf /var/lib/apt/lists/* \
 && ln -s "$(dpkg -L libfaketime | grep 'libfaketime.so.1$')" /usr/local/lib/libfaketime.so.1
ENV LD_PRELOAD=/usr/local/lib/libfaketime.so.1 \
    FAKETIME_DONT_FAKE_MONOTONIC=1
USER ${RUN_AS}
