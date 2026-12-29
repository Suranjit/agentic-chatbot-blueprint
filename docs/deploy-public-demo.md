# Deploy a public demo on AWS

`make deploy-app-aws` puts the chatbot on the internet with a **hard monthly cost ceiling**. It is
sized for a demo anyone can try: the support agent, one shared login, and limits that hold whatever
visitors send.

```bash
make deploy-app-aws STAGE=demo \
  APP_DOMAIN=chat.example.com \
  CERT_ARN=arn:aws:acm:us-east-1:<account>:certificate/<id> \
  FRAME_ANCESTORS=https://example.com \
  BEDROCK_MODEL_ID=qwen.qwen3-32b-v1:0
```

Before the first deploy:

1. Request a certificate for `APP_DOMAIN` in us-east-1 (`aws acm request-certificate --validation-method DNS`) and add its validation CNAME at your DNS host.
2. After the deploy, point a CNAME for `APP_DOMAIN` at the `CloudFrontDomain` output.
3. Subscribe to the `BudgetAlerts` SNS topic if you want email alerts.

## What it runs

| Part           | AWS                                                                           |
| -------------- | ----------------------------------------------------------------------------- |
| Web app        | S3, served by CloudFront                                                      |
| API and worker | Two containers on one t4g.micro instance, reachable only through CloudFront   |
| Data           | The data stack, with fixed DynamoDB capacity                                  |
| Model          | Bedrock (`BEDROCK_MODEL_ID`)                                                  |
| Sign-in        | A shared demo account; its password is generated and served to "Try the demo" |

There is no load balancer and no NAT gateway: the instance sits in a public subnet for outbound
calls, and its security group admits only CloudFront's origin-facing addresses on the API port.
CloudFront reaches it through a VPC origin.

## The limits

| Limit                       | Default                   | Enforced by                                      |
| --------------------------- | ------------------------- | ------------------------------------------------ |
| Messages per chat           | 5                         | API                                              |
| Messages per visitor a day  | 5                         | API, by hashed IP address (best effort)          |
| Messages a day, all users   | 100                       | API, atomic counter in DynamoDB                  |
| Model spend                 | $0.20/day, $6/month       | Worker: every call reserves its worst case first |
| Requests per minute per IP  | 120                       | API                                              |
| DynamoDB throughput         | 15 read, ≤ 15 write units | Fixed table capacity                             |
| AWS bill for these services | $16/month                 | AWS Budgets stops the instance                   |

Override any of them with `CDK_ARGS`, for example `CDK_ARGS="-c turnsPerDay=50 -c budgetDailyUsd=0.1"`.
The names are in [`infra/bin/app.ts`](../infra/bin/app.ts).

**Why the model budget holds.** Before each model call, the worker estimates the call's worst-case
cost (input tokens over-estimated from the request size, plus the full output allowance) and adds it
to the day's and the month's spend with a conditional write that fails if the total would pass the
limit. The call is refused if it fails. After the call, the unused part is given back. No number of
requests, visitors or workers can push spending past the limit. Set the prices
(`priceInputPerMillion`, `priceOutputPerMillion`) to your model's.

**What is not a hard limit.** The per-visitor limit keys on the IP address CloudFront reports, so a
visitor who changes address gets five more messages; the site-wide limits still apply.

## The cost ceiling

With the defaults, in us-east-1:

| Item                          | Per month     |
| ----------------------------- | ------------- |
| t4g.micro instance, 8 GB disk | about $6.80   |
| Its public IPv4 address       | about $3.65   |
| Secrets Manager (2 secrets)   | $0.80         |
| DynamoDB, S3, SQS, CloudWatch | under $0.50   |
| Model (hard limit)            | at most $6    |
| **Total**                     | **under $18** |

CloudFront's always-free tier covers 1 TB and 10 million requests a month. Requests past that are
billed, and no setting in this stack can cap them. To close that gap, put the distribution on
CloudFront's **flat-rate Free plan** in the CloudFront console (Distribution → Pricing plan): it has
no overage charges and includes AWS WAF and DDoS protection.

The AWS budget is a backstop: AWS Budgets reports with a delay of hours, so the app's own limits are
what hold in real time. The budget counts only the services this stack uses, because an account may
have unrelated costs.

## Remove it

```bash
make destroy-app-aws STAGE=demo   # app stack
make destroy-aws STAGE=demo       # data stack
```
