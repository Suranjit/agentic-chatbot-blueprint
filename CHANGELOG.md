# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Milestone 0 spike:
  - CDK `DataStack`, deployable to AWS Emulator and to AWS with `cdk deploy`.
  - AWS behavior contract suite for DynamoDB admission transactions, fenced leases, journal and GSI queries, SQS redelivery and DLQ, S3, Secrets Manager and Cognito.
  - `ModelProvider` contract with scripted, OpenAI-compatible (Ollama) and Bedrock providers.
  - Cognito JWT verifier that locates keys through OIDC discovery on the configured endpoint.
- Repository tooling: CI (lint, typecheck, unit tests, synth, emulator lane), AWS lane via GitHub OIDC, CodeQL, dependency review, OpenSSF Scorecard and Dependabot.
