"""Create the API stack on the local AWS Emulator and write the ids to .dev/emulator.json.

Local tests only; production uses Terraform. Safe to run again: existing resources are reused
and the Lambda code and settings are updated.

    .venv/bin/python scripts/bootstrap_emulator.py [--port 9297]
"""

import argparse
import io
import json
import os
import ssl
import subprocess
import sys
import time
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REGION = "us-east-1"
NAMES = {
    "table": "omp",
    "bucket": "omp-dev",
    "pool": "omp",
    "client": "omp-web",
    "secret": "omp/dev",
    "role": "omp-api",
    "function": "omp-api",
    "api": "omp",
    "stripe_function": "omp-fake-stripe",
    "stripe_api": "omp-fake-stripe",
    "stripe_bucket": "omp-fake-stripe",
    "mail_function": "omp-fake-mail",
    "mail_bucket": "omp-fake-mail",
    "mail_key": "alias/omp-fake-mail",
}
SECRET = {
    "stripe_secret_key": "sk_test_fake",
    "stripe_webhook_secret": "whsec_test_fake",
    "hf_token": "",
}
LOGS = {
    "Effect": "Allow",
    "Action": ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
    "Resource": "*",
}
_CRED_VARS = (
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_SECURITY_TOKEN",
    "AWS_PROFILE",
    "AWS_DEFAULT_PROFILE",
    "AWS_ROLE_ARN",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_CONTAINER_AUTHORIZATION_TOKEN",
)


def emulator_dir(port):
    return os.path.expanduser(f"~/.aws/emulator/{port}")


def use_emulator(port=9297):
    """Point this process (and children) at the emulator and drop any real AWS credentials."""
    for name in _CRED_VARS:
        os.environ.pop(name, None)
    home = emulator_dir(port)
    os.environ.update(
        AWS_ENDPOINT_URL=f"https://127.0.0.1:{port}",
        AWS_SHARED_CREDENTIALS_FILE=os.path.join(home, "emulator_credentials"),
        AWS_CONFIG_FILE=os.path.join(home, "config"),
        AWS_CA_BUNDLE=os.path.join(home, "ca.pem"),
        AWS_DEFAULT_REGION=REGION,
        AWS_REGION=REGION,
        AWS_EC2_METADATA_DISABLED="true",
    )


def conf_path(port=9297):
    name = "emulator.json" if port == 9297 else f"emulator-{port}.json"
    return os.path.join(ROOT, ".dev", name)


def healthy(port):
    ca = os.path.join(emulator_dir(port), "ca.pem")
    if not os.path.exists(ca):
        return False
    try:
        ctx = ssl.create_default_context(cafile=ca)
        url = f"https://127.0.0.1:{port}/__admin/health"
        with urllib.request.urlopen(url, context=ctx, timeout=2) as r:
            return r.status == 200
    except OSError:
        return False


def ensure_emulator(port):
    """Start the emulator in the background unless it already answers."""
    if healthy(port):
        return
    logs = os.path.join(ROOT, ".dev", "logs")
    os.makedirs(logs, exist_ok=True)
    with open(os.path.join(logs, f"emulator-{port}.log"), "ab") as out:
        subprocess.Popen(
            ["aws-emulator", "--telemetry", "off", "--port", str(port)],
            stdout=out,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    for _ in range(120):
        time.sleep(0.5)
        if healthy(port):
            return
    sys.exit(f"the AWS Emulator did not start on port {port}")


def build_zip():
    subprocess.run([os.path.join(ROOT, "scripts", "build_lambda.sh")], check=True, cwd=ROOT)
    with open(os.path.join(ROOT, "build", "api.zip"), "rb") as f:
        return f.read()


def zip_one(path, name):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.write(path, name)
    return buf.getvalue()


def ensure_table(boto3):
    ddb = boto3.client("dynamodb")
    if NAMES["table"] not in ddb.list_tables()["TableNames"]:
        ddb.create_table(
            TableName=NAMES["table"],
            KeySchema=[
                {"AttributeName": "PK", "KeyType": "HASH"},
                {"AttributeName": "SK", "KeyType": "RANGE"},
            ],
            AttributeDefinitions=[
                {"AttributeName": "PK", "AttributeType": "S"},
                {"AttributeName": "SK", "AttributeType": "S"},
            ],
            BillingMode="PAY_PER_REQUEST",
        )
        ddb.get_waiter("table_exists").wait(TableName=NAMES["table"])
        ddb.update_time_to_live(
            TableName=NAMES["table"],
            TimeToLiveSpecification={"Enabled": True, "AttributeName": "ttl"},
        )


def ensure_bucket(boto3, name):
    s3 = boto3.client("s3")
    if name not in [b["Name"] for b in s3.list_buckets().get("Buckets", [])]:
        s3.create_bucket(Bucket=name)


def ensure_pool(boto3, mail=None):
    """The user pool; `mail` is (lambda arn, kms key arn) for the fake email sender."""
    idp = boto3.client("cognito-idp")
    settings = {
        "AutoVerifiedAttributes": ["email"],
        "Policies": {
            "PasswordPolicy": {
                "MinimumLength": 8,
                "RequireUppercase": False,
                "RequireLowercase": False,
                "RequireNumbers": False,
                "RequireSymbols": False,
            }
        },
    }
    if mail:
        settings["LambdaConfig"] = {
            "CustomEmailSender": {"LambdaVersion": "V1_0", "LambdaArn": mail[0]},
            "KMSKeyID": mail[1],
        }
    pools = idp.list_user_pools(MaxResults=60)["UserPools"]
    pool_id = next((p["Id"] for p in pools if p["Name"] == NAMES["pool"]), None)
    if pool_id:
        idp.update_user_pool(UserPoolId=pool_id, **settings)
    else:
        pool_id = idp.create_user_pool(
            PoolName=NAMES["pool"], UsernameAttributes=["email"], **settings
        )["UserPool"]["Id"]
    clients = idp.list_user_pool_clients(UserPoolId=pool_id, MaxResults=60)["UserPoolClients"]
    client_id = next((c["ClientId"] for c in clients if c["ClientName"] == NAMES["client"]), None)
    if not client_id:
        client_id = idp.create_user_pool_client(
            UserPoolId=pool_id,
            ClientName=NAMES["client"],
            GenerateSecret=False,
            ExplicitAuthFlows=[
                "ALLOW_USER_PASSWORD_AUTH",
                "ALLOW_USER_SRP_AUTH",
                "ALLOW_REFRESH_TOKEN_AUTH",
            ],
        )["UserPoolClient"]["ClientId"]
    return pool_id, client_id


def ensure_secret(boto3):
    sm = boto3.client("secretsmanager")
    try:
        arn = sm.describe_secret(SecretId=NAMES["secret"])["ARN"]
        sm.put_secret_value(SecretId=arn, SecretString=json.dumps(SECRET))
    except sm.exceptions.ResourceNotFoundException:
        arn = sm.create_secret(Name=NAMES["secret"], SecretString=json.dumps(SECRET))["ARN"]
    return arn


def ensure_role(boto3, name, statements):
    iam = boto3.client("iam")
    trust = {
        "Version": "2012-10-17",
        "Statement": [
            {
                "Effect": "Allow",
                "Principal": {"Service": "lambda.amazonaws.com"},
                "Action": "sts:AssumeRole",
            }
        ],
    }
    try:
        arn = iam.get_role(RoleName=name)["Role"]["Arn"]
    except iam.exceptions.NoSuchEntityException:
        arn = iam.create_role(RoleName=name, AssumeRolePolicyDocument=json.dumps(trust))["Role"][
            "Arn"
        ]
    policy = {"Version": "2012-10-17", "Statement": statements}
    iam.put_role_policy(RoleName=name, PolicyName="main", PolicyDocument=json.dumps(policy))
    return arn


def wait_function(lam, name):
    for _ in range(240):
        conf = lam.get_function_configuration(FunctionName=name)
        if conf.get("State") == "Active" and conf.get("LastUpdateStatus") in (None, "Successful"):
            return conf
        if "Failed" in (conf.get("State"), conf.get("LastUpdateStatus")):
            sys.exit(f"Lambda {name} failed: {conf.get('LastUpdateStatusReason')}")
        time.sleep(0.5)
    sys.exit(f"Lambda {name} did not become active")


def ensure_function(boto3, name, role, handler, code, variables, timeout=30, memory=256):
    lam = boto3.client("lambda")
    settings = {
        "Role": role,
        "Handler": handler,
        "Runtime": "python3.12",
        "Timeout": timeout,
        "MemorySize": memory,
        "Environment": {"Variables": variables},
    }
    try:
        lam.get_function(FunctionName=name)
    except lam.exceptions.ResourceNotFoundException:
        arn = lam.create_function(FunctionName=name, Code={"ZipFile": code}, **settings)
        wait_function(lam, name)
        return arn["FunctionArn"]
    lam.update_function_code(FunctionName=name, ZipFile=code)
    wait_function(lam, name)
    lam.update_function_configuration(FunctionName=name, **settings)
    return wait_function(lam, name)["FunctionArn"]


def ensure_http_api(boto3, name, function_arn):
    """An HTTP API with one $default route to one Lambda; the Lambda does all auth."""
    apig = boto3.client("apigatewayv2")
    api = next((a for a in apig.get_apis()["Items"] if a["Name"] == name), None)
    if api:
        api_id = api["ApiId"]
        for r in apig.get_routes(ApiId=api_id)["Items"]:
            apig.delete_route(ApiId=api_id, RouteId=r["RouteId"])
        for a in apig.get_authorizers(ApiId=api_id)["Items"]:
            apig.delete_authorizer(ApiId=api_id, AuthorizerId=a["AuthorizerId"])
        for i in apig.get_integrations(ApiId=api_id)["Items"]:
            apig.delete_integration(ApiId=api_id, IntegrationId=i["IntegrationId"])
    else:
        api = apig.create_api(Name=name, ProtocolType="HTTP")
        api_id = api["ApiId"]
        apig.create_stage(ApiId=api_id, StageName="$default", AutoDeploy=True)
    target = (
        "integrations/"
        + apig.create_integration(
            ApiId=api_id,
            IntegrationType="AWS_PROXY",
            IntegrationUri=function_arn,
            PayloadFormatVersion="2.0",
            TimeoutInMillis=30000,
        )["IntegrationId"]
    )
    apig.create_route(ApiId=api_id, RouteKey="$default", Target=target)
    lam = boto3.client("lambda")
    try:
        lam.remove_permission(FunctionName=function_arn, StatementId="apigateway")
    except lam.exceptions.ResourceNotFoundException:
        pass
    account = function_arn.split(":")[4]
    lam.add_permission(
        FunctionName=function_arn,
        StatementId="apigateway",
        Action="lambda:InvokeFunction",
        Principal="apigateway.amazonaws.com",
        SourceArn=f"arn:aws:execute-api:{REGION}:{account}:{api_id}/*",
    )
    return api_id, apig.get_api(ApiId=api_id)["ApiEndpoint"]


def api_policy(account, pool_id, secret_arn, bucket):
    table = f"arn:aws:dynamodb:{REGION}:{account}:table/{NAMES['table']}"
    return [
        {
            "Effect": "Allow",
            "Action": [
                "dynamodb:GetItem",
                "dynamodb:PutItem",
                "dynamodb:UpdateItem",
                "dynamodb:DeleteItem",
                "dynamodb:Query",
                "dynamodb:Scan",
                "dynamodb:BatchWriteItem",
                "dynamodb:ConditionCheckItem",
            ],
            "Resource": [table],
        },
        {
            "Effect": "Allow",
            "Action": ["s3:GetObject", "s3:DeleteObject", "s3:ListBucket"],
            "Resource": [f"arn:aws:s3:::{bucket}", f"arn:aws:s3:::{bucket}/*"],
        },
        {"Effect": "Allow", "Action": "secretsmanager:GetSecretValue", "Resource": secret_arn},
        {
            "Effect": "Allow",
            "Action": ["cognito-idp:AdminDeleteUser"],
            "Resource": f"arn:aws:cognito-idp:{REGION}:{account}:userpool/{pool_id}",
        },
        {"Effect": "Allow", "Action": ["ecs:RunTask", "ecs:StopTask"], "Resource": "*"},
        LOGS,
    ]


def deploy_fake_stripe(boto3, account):
    ensure_bucket(boto3, NAMES["stripe_bucket"])
    role = ensure_role(
        boto3,
        NAMES["stripe_function"],
        [
            {
                "Effect": "Allow",
                "Action": ["s3:PutObject"],
                "Resource": f"arn:aws:s3:::{NAMES['stripe_bucket']}/*",
            },
            LOGS,
        ],
    )
    code = zip_one(os.path.join(ROOT, "scripts", "fake_stripe.py"), "fake_stripe.py")
    variables = {
        "FAKE_STRIPE_KEY": SECRET["stripe_secret_key"],
        "FAKE_STRIPE_BUCKET": NAMES["stripe_bucket"],
    }
    arn = ensure_function(
        boto3, NAMES["stripe_function"], role, "fake_stripe.handler", code, variables
    )
    return ensure_http_api(boto3, NAMES["stripe_api"], arn)[1]


def deploy_fake_mail(boto3):
    """Cognito's custom email sender: stores each message's encrypted code in S3."""
    ensure_bucket(boto3, NAMES["mail_bucket"])
    kms = boto3.client("kms")
    try:
        key = kms.describe_key(KeyId=NAMES["mail_key"])["KeyMetadata"]["Arn"]
    except kms.exceptions.NotFoundException:
        key = kms.create_key(Description="omp fake mail")["KeyMetadata"]["Arn"]
        kms.create_alias(AliasName=NAMES["mail_key"], TargetKeyId=key)
    role = ensure_role(
        boto3,
        NAMES["mail_function"],
        [
            {
                "Effect": "Allow",
                "Action": ["s3:PutObject"],
                "Resource": f"arn:aws:s3:::{NAMES['mail_bucket']}/*",
            },
            LOGS,
        ],
    )
    code = zip_one(os.path.join(ROOT, "scripts", "fake_mail.py"), "fake_mail.py")
    variables = {"FAKE_MAIL_BUCKET": NAMES["mail_bucket"]}
    arn = ensure_function(boto3, NAMES["mail_function"], role, "fake_mail.handler", code, variables)
    lam = boto3.client("lambda")
    try:
        lam.remove_permission(FunctionName=arn, StatementId="cognito")
    except lam.exceptions.ResourceNotFoundException:
        pass
    lam.add_permission(
        FunctionName=arn,
        StatementId="cognito",
        Action="lambda:InvokeFunction",
        Principal="cognito-idp.amazonaws.com",
    )
    return arn, key


def bootstrap(port=9297, web_origin="http://localhost:8000", stripe_api_base=None, **overrides):
    use_emulator(port)
    ensure_emulator(port)
    import boto3

    account = boto3.client("sts").get_caller_identity()["Account"]
    ensure_table(boto3)
    ensure_bucket(boto3, NAMES["bucket"])
    mail = deploy_fake_mail(boto3)
    pool_id, client_id = ensure_pool(boto3, mail)
    secret_arn = ensure_secret(boto3)
    if not stripe_api_base:
        stripe_api_base = deploy_fake_stripe(boto3, account)
    role = ensure_role(
        boto3, NAMES["role"], api_policy(account, pool_id, secret_arn, NAMES["bucket"])
    )
    variables = {
        "OMP_TABLE": NAMES["table"],
        "OMP_BUCKET": NAMES["bucket"],
        "OMP_USER_POOL_ID": pool_id,
        "OMP_USER_POOL_CLIENT_ID": client_id,
        "OMP_SECRETS_ID": secret_arn,
        "OMP_WORKER_LAUNCH": "none",
        "OMP_MAX_LEASES": "2",
        "OMP_CREDITS_PER_SECOND": "1",
        "OMP_SIGNUP_CREDITS": "600",
        "OMP_WEB_ORIGIN": web_origin,
        "OMP_STRIPE_API_BASE": stripe_api_base,
    } | {k: str(v) for k, v in overrides.items()}
    arn = ensure_function(
        boto3, NAMES["function"], role, "omp_api.handler.handler", build_zip(), variables
    )
    api_id, api_url = ensure_http_api(boto3, NAMES["api"], arn)
    out = {
        "endpoint": os.environ["AWS_ENDPOINT_URL"],
        "region": REGION,
        "account": account,
        "ca_bundle": os.environ["AWS_CA_BUNDLE"],
        "api_url": api_url,
        "api_id": api_id,
        "function": NAMES["function"],
        "table": NAMES["table"],
        "bucket": NAMES["bucket"],
        "user_pool_id": pool_id,
        "user_pool_client_id": client_id,
        "cognito_endpoint": os.environ["AWS_ENDPOINT_URL"],
        "secrets_id": secret_arn,
        "stripe_api_base": stripe_api_base,
        "stripe_bucket": NAMES["stripe_bucket"],
        "mail_bucket": NAMES["mail_bucket"],
        "web_origin": web_origin,
        "lambda_env": variables,
    }
    os.makedirs(os.path.join(ROOT, ".dev"), exist_ok=True)
    with open(conf_path(port), "w") as f:
        json.dump(out, f, indent=2)
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--port", type=int, default=9297)
    p.add_argument("--web-origin", default="http://localhost:8000")
    p.add_argument("--stripe-api-base", help="default: deploy a fake Stripe on the emulator")
    p.add_argument("--max-leases", default="2")
    p.add_argument("--signup-credits", default="600")
    a = p.parse_args()
    out = bootstrap(
        a.port,
        a.web_origin,
        a.stripe_api_base,
        OMP_MAX_LEASES=a.max_leases,
        OMP_SIGNUP_CREDITS=a.signup_credits,
    )
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
