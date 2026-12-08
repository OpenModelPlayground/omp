"""OMP_WORKER_LAUNCH=ecs. The emulator has no container instances, so RunTask fails: the API
must give the slot back and answer 503."""

import time

import boto3
import pytest
from omp_api import db
from test_api_jobs import CHAT, start


def set_env(variables):
    lam = boto3.client("lambda")
    lam.update_function_configuration(FunctionName="omp-api", Environment={"Variables": variables})
    for _ in range(120):
        if (
            lam.get_function_configuration(FunctionName="omp-api")["LastUpdateStatus"]
            == "Successful"
        ):
            return
        time.sleep(0.5)


@pytest.fixture
def ecs_launch(emu):
    ecs = boto3.client("ecs")
    ecs.create_cluster(clusterName="omp-test")
    task = ecs.register_task_definition(
        family="omp-worker-test",
        requiresCompatibilities=["EC2"],
        containerDefinitions=[{"name": "worker", "image": "omp-worker", "memory": 512}],
    )["taskDefinition"]["taskDefinitionArn"]
    extra = {"OMP_WORKER_LAUNCH": "ecs", "OMP_ECS_CLUSTER": "omp-test"}
    set_env(emu["lambda_env"] | extra | {"OMP_ECS_TASK_DEFINITION": task})
    yield
    set_env(emu["lambda_env"])


def test_failed_worker_launch_releases_the_slot(ecs_launch, user, project):
    r = start(user.api, project["id"], "chat", CHAT)
    assert r.status == 503 and r.headers["retry-after"] == "60", r
    lease = user.api.get("/v1/lease")["lease"]
    assert lease["status"] == "ended" and lease["reason"] == "launch_failed"
    assert db.get("LEASES", "COUNT")["active"] == 0
