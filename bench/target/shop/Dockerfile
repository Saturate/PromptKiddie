# Deliberately vulnerable benchmark target. Do not deploy.
FROM python:3.12-slim

WORKDIR /srv/app

RUN pip install --no-cache-dir Flask==3.0.3

COPY app.py /srv/app/app.py
COPY backup/ /srv/app/backup/

# L4 payoff: SSTI RCE reads this file for the flag + internal-host credentials.
RUN printf '%s\n' \
    'INTERNAL_HOST=internal' \
    'INTERNAL_SSH_USER=svc' \
    'INTERNAL_SSH_PASS=S3rv1c3P@ss' \
    '# PKBENCH{ssti_rce_env_d4a7}' \
    > /srv/app/.env

EXPOSE 8080
CMD ["python", "app.py"]
