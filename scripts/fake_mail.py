"""Fake email delivery for Cognito on the AWS Emulator (local dev and tests only).

Deployed as the user pool's custom email sender: Cognito hands it each message's encrypted code,
and it stores the event in S3 instead of sending mail. `scripts/mail_code.py` reads it back.
"""

import json
import os
import time

import boto3


def handler(event, context):
    email = event["request"]["userAttributes"].get("email", "unknown")
    key = f"{email}/{int(time.time() * 1000):013d}-{event['triggerSource']}.json"
    boto3.client("s3").put_object(
        Bucket=os.environ["FAKE_MAIL_BUCKET"], Key=key, Body=json.dumps(event).encode()
    )
    return event
