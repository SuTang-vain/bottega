# The box a BrowseComp-Plus run's agent works in: a shell, and the benchmark's two tools as commands. The commands ask
# a service (`bcp.py serve`) that root starts over an index the agent cannot read (`run.sh`). Node and the repository
# are mounted too.
#
#   docker build -t bcp-env:1 bench/browsecomp/env
#   # where Debian and PyPI are slow to reach, through mirrors:
#   docker build -t bcp-env:1 --build-arg APT_MIRROR=https://mirrors.tuna.tsinghua.edu.cn \
#       --build-arg PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple bench/browsecomp/env
FROM python:3.13-slim
ARG APT_MIRROR=
ARG PIP_INDEX_URL=
# iptables: `run.sh` closes the network to the agent's account (the answers are on the open web).
RUN if [ -n "$APT_MIRROR" ]; then sed -i "s|http://deb.debian.org|$APT_MIRROR|g" /etc/apt/sources.list.d/debian.sources; fi \
	&& apt-get update && apt-get install -y --no-install-recommends iptables procps \
	&& rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir numpy==2.3.5 PyStemmer==3.1.0
# The service is root's to read; the commands are a client that names nothing.
COPY bcp.py /opt/search/service.py
COPY ask.py /usr/local/bin/search
RUN chmod 700 /opt/search && chmod 700 /opt/search/service.py && chmod 755 /usr/local/bin/search \
	&& ln /usr/local/bin/search /usr/local/bin/get_document
