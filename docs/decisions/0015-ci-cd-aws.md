# 0015 CI/CD and AWS hosting
Date: 2026-12-30
Approver: project owner (Victor Amega). Asked for a GitHub CI/CD pipeline that deploys to AWS and a destroy workflow; confirmed plan choices 1 to 5 and the host name `crisisline.aerobriefs.com`. Earlier answers: owns a domain, AWS account in us-east-1, SQLite is fine.

## Context
Live Twilio tests (P1.13, P4.5, P8.6) and judge access (P9.5) need a public HTTPS and `wss://` host. Calls last up to 20 minutes and call state is held in one process's memory (decision 0007), so the server must be a single long-lived process.

## Decision
1. **Hosting.** One EC2 `t3.small` (x86, Amazon Linux 2023) in us-east-1 runs two containers: the app and Caddy. Caddy gets a Let's Encrypt certificate for the domain and forwards HTTPS and WebSocket traffic to the app. `t3.medium` is the other allowed size (`INSTANCE_TYPE` variable).
2. **Data.** SQLite on a separate encrypted gp3 disk (8 GiB) mounted at `/srv/crisisline/data`, so the server can be replaced without losing data. No automatic backups; destroy can take a final snapshot.
3. **Infrastructure as code.** CloudFormation: `deploy/aws/bootstrap.yml` (run once by the owner) and `deploy/aws/stack.yml` (managed only by the workflows).
4. **AWS access.** GitHub OIDC. The deploy role trusts only jobs in this repository's `production` environment (immutable subject `repo:vamegah@102638632/crisis-line@1516855208:environment:production`). Its policy is limited to the `crisisline` stack, its instance role, ECR repository, `/crisisline/*` parameters, Run Command on instances tagged `crisisline:stack`, and Route 53 records. No AWS keys are stored in GitHub.
5. **Approval.** Every deploy and destroy waits for a required reviewer of the `production` environment.
6. **Secrets.** Stored as `production` environment secrets in GitHub. The deploy writes them to SSM Parameter Store as SecureString under `/crisisline/app/`. The server reads them into a root-only env file at deploy time. Values are never printed.
7. **Server access.** No SSH and no port 22. Deploys use SSM Run Command; an operator can use Session Manager.
8. **DNS.** Optional `HOSTED_ZONE_ID`. If set, the stack creates the A record in Route 53. If empty, the deploy prints the fixed IP and the owner adds the A record at their DNS host.
9. **Pipeline.** `ci.yml` runs on every pull request and push to `main`: typecheck, lint, tests, build, audit, secret scan, PostgreSQL tests in Docker, cfn-lint, shellcheck, actionlint and an image build. `deploy.yml` runs after CI passes on a push to `main` (or by hand from `main`) and deploys the exact commit CI tested. `destroy.yml` is manual only.
10. **Destroy.** Needs the typed confirmation `crisisline` and the reviewer. By default it stops the app, snapshots the data disk (kept outside the stack), deletes the stack (server, disk, IP, ECR images, managed DNS record) and the `/crisisline/app/*` parameters. The bootstrap stack stays.
11. **Pinning.** Actions are pinned to commit SHAs and base images to digests (`docs/integration-evidence.md`). Image tags in ECR are immutable; a re-run of the same commit reuses its image.
12. **Rollback.** The server script keeps the previous image. If the new one does not report ready on `/readyz`, it starts the previous image again and the deploy fails.

## Alternatives rejected
- **Vercel.** Functions stop after at most 300, 800 or 1,800 seconds depending on the plan, shorter than a 20-minute call, and they cannot hold call state in one long-lived process.
- **Load balancer or CloudFront in front.** Not needed with an owned domain and Caddy; adds cost.
- **Terraform.** Needs a state backend; CloudFormation keeps state in AWS.
- **Owner enters secrets in SSM by hand.** More steps; GitHub environment secrets already need the reviewer.
- **Script sent inline through Run Command.** The deploy script ships inside the image instead, so the server runs the version that matches the image and there is no command-size concern.

## Consequences
- Estimated cost about $21 per month while the stack exists (730 hours): `t3.small` $0.0208/h (about $15.18), public IPv4 $0.005/h (about $3.65), 28 GB gp3 at $0.08/GB-month (about $2.24), ECR storage under $0.20. Data transfer and snapshots are extra. Prices checked 2026-12-30; the IPv4 rate is from AWS, the instance and gp3 rates from third-party price lists. Not verified against an AWS bill.
- One server is a single point of failure. A restart drops calls in progress.
- The first deploy needs DNS to point at the IP before Caddy can get a certificate; until then the deploy ends with a warning and no HTTPS check.
- `PUBLIC_BASE_URL` on the server is always `https://DOMAIN`, which Twilio signature checks depend on.
- Not yet run against AWS. Bootstrap, first deploy and destroy need the owner's approval.

## Amendment 2026-12-31: own network
The first deploy failed: "No default VPC for this user" (the owner's account has no default VPC in us-east-1). Owner chose option (b): the stack creates its own VPC (10.80.0.0/16), one public subnet (10.80.1.0/24) in the first availability zone, an internet gateway, and a route table with a default route. No NAT gateway, so no added cost. The subnet gives the instance a public address at launch, because first boot needs the internet before the Elastic IP is attached; the Elastic IP then replaces it. First boot retries the Docker install for up to 5 minutes. The deploy role gained the matching create, modify and delete permissions for VPCs, subnets, internet gateways and route tables (same region condition), so the bootstrap stack must be updated. Destroy removes the network with the stack. Rejected: recreating the default VPC, because the stack would depend on account state that someone removed.

## Amendment 2026-12-31: settings guards
Found while setting up browser calling (the TwiML App needs the upgraded account, so only four of its five settings could be set): a deploy with settings the server refuses would have taken the site down, because the rollback reused the new settings file, and a deploy of the same image with new settings had no rollback at all. Owner chose to fix both:
1. `deploy.yml` "Check required settings" rejects a partial browser-calling set (all five or none) before AWS is touched, naming the missing ones.
2. `server-deploy.sh` keeps the previous settings as `app.env.previous`. If the new version does not become ready, it restores them (keeping the rejected file as `app.env.failed` for inspection) and starts the previous image again, also when the image did not change.
`deploy/aws/test-rollback.sh` tests the rollback offline with fake `docker` and `aws` commands and runs in CI; against the previous script it fails ("settings were not restored").
