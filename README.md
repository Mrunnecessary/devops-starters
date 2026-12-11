# DevOps starters

Pick your stack and get ready-to-commit files for a real project:

- **Pipeline:** GitHub Actions, GitLab CI or Jenkins (test → build → deploy, with an optional approval step before production)
- **App:** Node.js, Python, Java (Maven) or a static website
- **Docker:** a small multi-stage Dockerfile that runs as a normal user
- **Kubernetes:** a Deployment and Service with probes and resource limits, plus a rolling update from the pipeline
- **Terraform (AWS):** a VPC with 2 public subnets, an EC2 web server (SSH from your IP only, IMDSv2, encrypted disk), a private S3 bucket behind CloudFront, and a **keyless deploy role** for GitHub Actions or GitLab CI (OIDC)

Everything runs in the browser. Open `index.html`, pick options, read the files, download a zip.

**Try it live:** [tryqbit.com/devops-starters.html](https://www.tryqbit.com/devops-starters.html)

## No keys, by design

The files never contain an access key or password:

- AWS deploys use **OIDC**: the CI gets a short-lived token for one IAM role, limited to your repo and branch (and the `production` environment), with only the permissions the deploy needs.
- Image registries use the CI's own token (`GITHUB_TOKEN`, `CI_JOB_TOKEN`).
- Anything secret (like a kubeconfig) goes in your CI's secret store, and the README tells you where.

## How it was checked

Every combination of options (144) was generated and checked:

- GitHub workflows with [actionlint](https://github.com/rhysd/actionlint)
- GitLab CI and Kubernetes files parsed as YAML, with the job structure checked
- every Terraform file parsed as HCL, and every resource, data source and variable reference checked to exist

The files have not been applied in a real AWS account by this project. Read `terraform plan` before every apply, and start in a test account.

## Use the generator in your own code

```js
const { generate } = require('./qbit-starters.js');
const { files } = generate({ ci: 'github', lang: 'node', docker: true, deploy: 's3', approval: true, tf: ['oidc'], repo: 'me/my-app' });
// files: { ".github/workflows/ci.yml": "...", "terraform/oidc.tf": "...", ... }
```

## Licence

MIT. Built by [Sandipan Biswas](https://www.tryqbit.com/founder.html), founder of [Qbit](https://www.tryqbit.com): free hands-on labs for Linux, cloud, Kubernetes, CI/CD, automation and security.
