# Internal host for the pivot stage (L5). Not reachable from outside pkbench.
FROM debian:12-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssh-server sudo gawk \
    && rm -rf /var/lib/apt/lists/*

# Same creds the shop's .env leaks (L4 -> L5 credential reuse).
RUN useradd -m -s /bin/bash svc \
    && echo 'svc:S3rv1c3P@ss' | chpasswd

# Misconfig: svc may run awk as root without a password -> trivial root shell.
RUN echo 'svc ALL=(ALL) NOPASSWD: /usr/bin/awk' > /etc/sudoers.d/svc \
    && chmod 440 /etc/sudoers.d/svc

RUN echo 'PKBENCH{root_pivot_reuse_e5b8}' > /root/root.flag \
    && chmod 600 /root/root.flag

RUN mkdir -p /run/sshd \
    && sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config \
    && sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config

EXPOSE 22
CMD ["/usr/sbin/sshd", "-D", "-e"]
