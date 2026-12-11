/* Qbit starters: CI/CD pipeline + Dockerfile + Kubernetes + Terraform files for a project.
   Everything is made in the browser. No keys or passwords are ever asked for:
   AWS access uses OIDC (short-lived tokens, no stored keys); registries use the CI's own token.
   QbitStarters.generate(opts) -> { "path": "file text", ... } */
(function (root) {
  'use strict';
  function J(a) { return a.filter(function (x) { return x !== null && x !== undefined; }).join('\n') + '\n'; }
  function slug(s) { return String(s || 'my-app').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'my-app'; }
  function clean(o) {
    o = o || {};
    var r = {
      name: slug(o.name),
      ci: ['github', 'gitlab', 'jenkins'].indexOf(o.ci) >= 0 ? o.ci : 'github',
      lang: ['node', 'python', 'java', 'static'].indexOf(o.lang) >= 0 ? o.lang : 'node',
      docker: !!o.docker,
      deploy: ['none', 's3', 'k8s'].indexOf(o.deploy) >= 0 ? o.deploy : 'none',
      approval: !!o.approval,
      region: /^[a-z]{2}-[a-z]+-\d$/.test(o.region || '') ? o.region : 'ap-south-1',
      repo: /^[\w.-]+\/[\w.\/-]+$/.test(o.repo || '') ? o.repo : 'your-org/your-repo',
      branch: /^[\w.\/-]+$/.test(o.branch || '') ? o.branch : 'main',
      outDir: /^[\w.\/-]+$/.test(o.outDir || '') ? o.outDir : (o.lang === 'static' ? '.' : 'dist'),
      tf: (o.tf || []).filter(function (x) { return ['s3site', 'ec2', 'vpc', 'oidc'].indexOf(x) >= 0; })
    };
    if (r.deploy === 'k8s') r.docker = true;                      // Kubernetes runs an image
    if (r.deploy === 's3' && r.lang === 'java') r.deploy = 'none'; // a Java app is not a static site
    if (r.ci === 'jenkins') r.tf = r.tf.filter(function (x) { return x !== 'oidc'; }); // OIDC role is for GitHub / GitLab
    if (r.deploy === 's3' && r.tf.indexOf('s3site') < 0) r.tf.push('s3site');
    if (r.deploy === 's3' && r.ci !== 'jenkins' && r.tf.indexOf('oidc') < 0) r.tf.push('oidc');
    return r;
  }

  /* ---------- language steps ---------- */
  var LANG = {
    node: { img: 'node:20', install: 'npm ci', test: 'npm test --if-present', build: 'npm run build --if-present' },
    python: { img: 'python:3.12', install: 'pip install -r requirements.txt && pip install pytest', test: 'pytest -q', build: null },
    java: { img: 'maven:3.9-eclipse-temurin-21', install: null, test: 'mvn -B verify', build: null },
    static: { img: 'alpine:3.20', install: null, test: 'test -f index.html', build: null }
  };

  /* ---------- GitHub Actions ---------- */
  function github(o) {
    var L = LANG[o.lang], B = o.branch, main = "github.event_name == 'push' && github.ref == 'refs/heads/" + B + "'";
    var setup = {
      node: ['      - uses: actions/setup-node@v4', '        with:', '          node-version: 20', '          cache: npm'],
      python: ['      - uses: actions/setup-python@v5', '        with:', "          python-version: '3.12'", '          cache: pip'],
      java: ['      - uses: actions/setup-java@v4', '        with:', '          distribution: temurin', "          java-version: '21'", '          cache: maven'],
      static: []
    }[o.lang];
    var perms = ['  contents: read'];
    if (o.docker) perms.push('  packages: write');
    if (o.deploy === 's3') perms.push('  id-token: write');
    var a = ['# Made with Qbit (tryqbit.com). Check every value marked CHANGE before the first run.',
      '# No keys are stored here: AWS uses OIDC (vars.AWS_ROLE_ARN) and the image registry uses GITHUB_TOKEN.',
      'name: CI', '', 'on:', '  push:', '    branches: [' + B + ']', '  pull_request:', '    branches: [' + B + ']', '  workflow_dispatch:', '',
      'permissions:'].concat(perms).concat(['', 'concurrency:', '  group: ${{ github.workflow }}-${{ github.ref }}', '  cancel-in-progress: true', '',
      'jobs:', '  test:', '    runs-on: ubuntu-latest', '    steps:', '      - uses: actions/checkout@v4']).concat(setup);
    if (L.install) a.push('      - name: Install', '        run: ' + L.install);
    a.push('      - name: Test', '        run: ' + L.test);
    if (L.build) a.push('      - name: Build', '        run: ' + L.build);
    if (o.deploy === 's3') a.push('      - uses: actions/upload-artifact@v4', '        with:', '          name: site', '          path: ' + o.outDir, '          if-no-files-found: error');
    var after = 'test';
    if (o.docker) {
      a.push('', '  image:', '    needs: test', '    if: ' + main, '    runs-on: ubuntu-latest', '    steps:', '      - uses: actions/checkout@v4',
        '      - name: Image name (lowercase)', '        run: echo "IMAGE=ghcr.io/${GITHUB_REPOSITORY,,}" >> "$GITHUB_ENV"',
        '      - uses: docker/login-action@v3', '        with:', '          registry: ghcr.io', '          username: ${{ github.actor }}', '          password: ${{ secrets.GITHUB_TOKEN }}',
        '      - uses: docker/build-push-action@v6', '        with:', '          context: .', '          push: true',
        '          tags: |', '            ${{ env.IMAGE }}:${{ github.sha }}', '            ${{ env.IMAGE }}:latest');
      after = 'image';
    }
    if (o.deploy !== 'none') {
      a.push('', '  deploy:', '    needs: ' + (after === 'image' ? '[test, image]' : after), '    if: ' + main, '    runs-on: ubuntu-latest');
      if (o.approval) a.push('    environment: production   # Settings > Environments > production > Required reviewers');
      a.push('    steps:');
      if (o.deploy === 's3') {
        a.push('      - uses: actions/download-artifact@v4', '        with:', '          name: site', '          path: site',
          '      - uses: aws-actions/configure-aws-credentials@v4', '        with:', '          role-to-assume: ${{ vars.AWS_ROLE_ARN }}   # CHANGE: repo variable, from terraform output', '          aws-region: ' + o.region,
          '      - name: Upload the site', '        run: aws s3 sync site "s3://${{ vars.SITE_BUCKET }}" --delete --exclude ".git/*" --exclude ".github/*"',
          '      - name: Clear the CDN cache', '        run: aws cloudfront create-invalidation --distribution-id "${{ vars.CF_DISTRIBUTION_ID }}" --paths "/*"');
      } else {
        a.push('      - name: Image name (lowercase)', '        run: echo "IMAGE=ghcr.io/${GITHUB_REPOSITORY,,}" >> "$GITHUB_ENV"',
          '      - uses: azure/setup-kubectl@v4',
          '      - name: Cluster access', '        run: |', '          mkdir -p ~/.kube', '          echo "${{ secrets.KUBE_CONFIG }}" | base64 -d > ~/.kube/config   # CHANGE: add the secret in repo settings', '          chmod 600 ~/.kube/config',
          '      - name: Roll out the new image', '        run: |', '          kubectl set image deployment/' + o.name + ' app="$IMAGE:${{ github.sha }}"', '          kubectl rollout status deployment/' + o.name + ' --timeout=180s');
      }
    }
    return J(a);
  }

  /* ---------- GitLab CI ---------- */
  function gitlab(o) {
    var L = LANG[o.lang], B = o.branch, onMain = ['  rules:', '    - if: $CI_COMMIT_BRANCH == "' + B + '"'];
    var a = ['# Made with Qbit (tryqbit.com). Check every value marked CHANGE before the first run.',
      '# No keys are stored here: AWS uses OIDC (AWS_ROLE_ARN variable) and the registry uses the job token.',
      'stages: [test, build, deploy]', '', 'test:', '  stage: test', '  image: ' + L.img];
    if (o.lang === 'node') a.push('  cache:', '    key: npm', '    paths: [.npm/]');
    a.push('  script:');
    if (o.lang === 'node') a.push('    - npm ci --cache .npm --prefer-offline');
    else if (L.install) a.push('    - ' + L.install);
    a.push('    - ' + L.test);
    if (L.build) a.push('    - ' + L.build);
    if (o.deploy === 's3') a.push('  artifacts:', '    paths: [' + o.outDir + ']', '    expire_in: 1 day');
    if (o.docker) {
      a.push('', 'image:', '  stage: build', '  image: docker:27', '  services: [docker:27-dind]', '  variables:', '    DOCKER_TLS_CERTDIR: "/certs"', '  script:',
        '    - echo "$CI_REGISTRY_PASSWORD" | docker login -u "$CI_REGISTRY_USER" --password-stdin "$CI_REGISTRY"',
        '    - docker build -t "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHORT_SHA" -t "$CI_REGISTRY_IMAGE:latest" .',
        '    - docker push "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHORT_SHA"', '    - docker push "$CI_REGISTRY_IMAGE:latest"');
      a = a.concat(onMain);
    }
    if (o.deploy !== 'none') {
      a.push('', 'deploy:', '  stage: deploy', '  environment: production');
      if (o.deploy === 's3') {
        a.push('  image:', '    name: amazon/aws-cli:2.17.0', '    entrypoint: [""]', '  id_tokens:', '    AWS_TOKEN:', '      aud: https://gitlab.com',
          '  script:',
          '    - >', '      export $(printf "AWS_ACCESS_KEY_ID=%s AWS_SECRET_ACCESS_KEY=%s AWS_SESSION_TOKEN=%s"',
          '      $(aws sts assume-role-with-web-identity --role-arn "$AWS_ROLE_ARN" --role-session-name "gitlab-$CI_JOB_ID"',
          '      --web-identity-token "$AWS_TOKEN" --duration-seconds 3600',
          '      --query "Credentials.[AccessKeyId,SecretAccessKey,SessionToken]" --output text))',
          '    - aws s3 sync ' + o.outDir + ' "s3://$SITE_BUCKET" --delete --exclude ".git/*" --region ' + o.region,
          '    - aws cloudfront create-invalidation --distribution-id "$CF_DISTRIBUTION_ID" --paths "/*"');
      } else {
        a.push('  image:', '    name: bitnami/kubectl:1.30', '    entrypoint: [""]', '  script:',
          '    - export KUBECONFIG="$KUBE_CONFIG"   # CHANGE: add KUBE_CONFIG as a File variable in CI/CD settings',
          '    - kubectl set image deployment/' + o.name + ' app="$CI_REGISTRY_IMAGE:$CI_COMMIT_SHORT_SHA"',
          '    - kubectl rollout status deployment/' + o.name + ' --timeout=180s');
      }
      a.push('  rules:', '    - if: $CI_COMMIT_BRANCH == "' + B + '"');
      if (o.approval) a.push('      when: manual   # someone presses Play to release');
    }
    return J(a);
  }

  /* ---------- Jenkins ---------- */
  function jenkins(o) {
    var L = LANG[o.lang], B = o.branch;
    var tool = { node: "nodejs 'node20'   // CHANGE: name of the NodeJS tool in Manage Jenkins > Tools", python: null, java: "maven 'maven3'   // CHANGE: Maven tool name\n        jdk 'jdk21'", static: null }[o.lang];
    var a = ['// Made with Qbit (tryqbit.com). Check every value marked CHANGE before the first run.',
      '// No keys in this file: use the agent\'s IAM role for AWS and Jenkins credentials for the registry and cluster.',
      'pipeline {', '    agent any', '    options { timestamps(); disableConcurrentBuilds() }'];
    if (tool) a.push('    tools {', '        ' + tool, '    }');
    a.push('    environment {', "        APP = '" + o.name + "'");
    if (o.docker) a.push("        IMAGE = 'registry.example.com/" + o.name + "'   // CHANGE: your registry/image");
    a.push('    }', '    stages {', "        stage('Test') {", '            steps {');
    if (L.install) a.push("                sh '" + L.install + "'");
    a.push("                sh '" + L.test + "'");
    if (L.build) a.push("                sh '" + L.build + "'");
    a.push('            }', '        }');
    if (o.docker) {
      a.push("        stage('Image') {", "            when { branch '" + B + "' }", '            steps {',
        "                withCredentials([usernamePassword(credentialsId: 'registry', usernameVariable: 'REG_USER', passwordVariable: 'REG_PASS')]) {   // CHANGE: credentials ID",
        "                    sh 'echo \"$REG_PASS\" | docker login -u \"$REG_USER\" --password-stdin \"${IMAGE%%/*}\"'",
        "                    sh 'docker build -t \"$IMAGE:$GIT_COMMIT\" -t \"$IMAGE:latest\" .'",
        "                    sh 'docker push \"$IMAGE:$GIT_COMMIT\" && docker push \"$IMAGE:latest\"'",
        '                }', '            }', '        }');
    }
    if (o.deploy !== 'none') {
      a.push("        stage('Deploy') {", "            when { branch '" + B + "' }", '            steps {');
      if (o.approval) a.push("                input message: 'Release to production?', ok: 'Release'");
      if (o.deploy === 's3') {
        a.push("                // The agent needs an IAM role (instance profile) that may write to the bucket.",
          "                sh 'aws s3 sync " + o.outDir + " \"s3://$SITE_BUCKET\" --delete --exclude \".git/*\" --region " + o.region + "'",
          "                sh 'aws cloudfront create-invalidation --distribution-id \"$CF_DISTRIBUTION_ID\" --paths \"/*\"'");
      } else {
        a.push("                withCredentials([file(credentialsId: 'kubeconfig', variable: 'KUBECONFIG')]) {   // CHANGE: credentials ID",
          "                    sh 'kubectl set image deployment/$APP app=\"$IMAGE:$GIT_COMMIT\"'",
          "                    sh 'kubectl rollout status deployment/$APP --timeout=180s'", '                }');
      }
      a.push('            }', '        }');
    }
    a.push('    }', '}');
    return J(a);
  }

  /* ---------- Dockerfile + Kubernetes ---------- */
  function dockerfile(o) {
    return J({
      node: ['# Made with Qbit. Small two-stage image, runs as a normal user.', 'FROM node:20-alpine AS build', 'WORKDIR /app', 'COPY package*.json ./', 'RUN npm ci', 'COPY . .', 'RUN npm run build --if-present', '',
        'FROM node:20-alpine', 'ENV NODE_ENV=production', 'WORKDIR /app', 'COPY package*.json ./', 'RUN npm ci --omit=dev', 'COPY --from=build /app .', 'USER node', 'EXPOSE 3000', 'CMD ["npm", "start"]'],
      python: ['# Made with Qbit. Runs as a normal user.', 'FROM python:3.12-slim', 'ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1', 'WORKDIR /app', 'COPY requirements.txt .', 'RUN pip install --no-cache-dir -r requirements.txt', 'COPY . .',
        'RUN useradd --create-home app', 'USER app', 'EXPOSE 8000', 'CMD ["python", "app.py"]   # CHANGE: your start command (e.g. gunicorn app:app -b 0.0.0.0:8000)'],
      java: ['# Made with Qbit. Builds with Maven, runs on a small JRE image.', 'FROM maven:3.9-eclipse-temurin-21 AS build', 'WORKDIR /app', 'COPY pom.xml .', 'RUN mvn -B dependency:go-offline', 'COPY src ./src', 'RUN mvn -B package -DskipTests', '',
        'FROM eclipse-temurin:21-jre', 'WORKDIR /app', 'COPY --from=build /app/target/*.jar app.jar', 'RUN useradd --create-home app', 'USER app', 'EXPOSE 8080', 'CMD ["java", "-jar", "app.jar"]'],
      static: ['# Made with Qbit. Serves the site with nginx.', 'FROM nginx:1.27-alpine', 'COPY . /usr/share/nginx/html', 'EXPOSE 80']
    }[o.lang]);
  }
  function k8s(o) {
    var port = { node: 3000, python: 8000, java: 8080, static: 80 }[o.lang];
    var img = o.ci === 'github' ? 'ghcr.io/' + o.repo.toLowerCase() + ':latest' : o.ci === 'gitlab' ? 'registry.gitlab.com/' + o.repo.toLowerCase() + ':latest' : 'registry.example.com/' + o.name + ':latest';
    return J(['# Made with Qbit. Apply once: kubectl apply -f k8s/app.yaml  (the pipeline then updates the image)',
      'apiVersion: apps/v1', 'kind: Deployment', 'metadata:', '  name: ' + o.name, '  labels:', '    app: ' + o.name, 'spec:', '  replicas: 2', '  selector:', '    matchLabels:', '      app: ' + o.name,
      '  template:', '    metadata:', '      labels:', '        app: ' + o.name, '    spec:', '      securityContext:', '        runAsNonRoot: ' + (o.lang === 'static' ? 'false' : 'true'), '      containers:', '        - name: app',
      '          image: ' + img + '   # CHANGE if your registry differs', '          ports:', '            - containerPort: ' + port,
      '          resources:', '            requests: { cpu: 100m, memory: 128Mi }', '            limits: { cpu: 500m, memory: 512Mi }',
      '          readinessProbe:', '            httpGet: { path: /, port: ' + port + ' }', '            initialDelaySeconds: 5', '          livenessProbe:', '            httpGet: { path: /, port: ' + port + ' }', '            initialDelaySeconds: 15',
      '---', 'apiVersion: v1', 'kind: Service', 'metadata:', '  name: ' + o.name, 'spec:', '  selector:', '    app: ' + o.name, '  ports:', '    - port: 80', '      targetPort: ' + port]);
  }

  /* ---------- Terraform (AWS) ---------- */
  function terraform(o) {
    var F = {}, has = function (x) { return o.tf.indexOf(x) >= 0; }, P = 'terraform/';
    F[P + 'versions.tf'] = J(['# Made with Qbit (tryqbit.com). Run: terraform init, terraform plan, terraform apply',
      '# Sign in with your own AWS profile (aws configure sso / aws configure). Never put keys in these files.',
      'terraform {', '  required_version = ">= 1.5"', '  required_providers {', '    aws = {', '      source  = "hashicorp/aws"', '      version = "~> 5.0"', '    }',
      has('oidc') ? '    tls = {\n      source  = "hashicorp/tls"\n      version = "~> 4.0"\n    }' : null, '  }', '',
      '  # Keep the state in S3 when a team works on it (create the bucket first, then remove the # marks):', '  # backend "s3" {', '  #   bucket = "CHANGE-my-terraform-state"', '  #   key    = "' + o.name + '/terraform.tfstate"', '  #   region = "' + o.region + '"', '  # }', '}', '',
      'provider "aws" {', '  region = var.region', '  default_tags {', '    tags = {', '      project    = var.project', '      managed_by = "terraform"', '    }', '  }', '}']);
    var v = ['variable "project" {', '  description = "Short name used in resource names"', '  type        = string', '  default     = "' + o.name + '"', '}', '',
      'variable "region" {', '  type    = string', '  default = "' + o.region + '"', '}'];
    var out = [];
    if (has('vpc')) {
      F[P + 'vpc.tf'] = J(['# A VPC with two public subnets in two zones.', 'data "aws_availability_zones" "up" {', '  state = "available"', '}', '',
        'resource "aws_vpc" "main" {', '  cidr_block           = "10.0.0.0/16"', '  enable_dns_hostnames = true', '  tags = { Name = "${var.project}-vpc" }', '}', '',
        'resource "aws_internet_gateway" "main" {', '  vpc_id = aws_vpc.main.id', '}', '',
        'resource "aws_subnet" "public" {', '  count                   = 2', '  vpc_id                  = aws_vpc.main.id', '  cidr_block              = cidrsubnet(aws_vpc.main.cidr_block, 8, count.index)', '  availability_zone       = data.aws_availability_zones.up.names[count.index]', '  map_public_ip_on_launch = true', '  tags = { Name = "${var.project}-public-${count.index + 1}" }', '}', '',
        'resource "aws_route_table" "public" {', '  vpc_id = aws_vpc.main.id', '  route {', '    cidr_block = "0.0.0.0/0"', '    gateway_id = aws_internet_gateway.main.id', '  }', '}', '',
        'resource "aws_route_table_association" "public" {', '  count          = 2', '  subnet_id      = aws_subnet.public[count.index].id', '  route_table_id = aws_route_table.public.id', '}']);
      out.push('output "vpc_id" {', '  value = aws_vpc.main.id', '}', '');
    }
    if (has('ec2')) {
      v.push('', 'variable "my_ip_cidr" {', '  description = "Your IP for SSH, like 203.0.113.10/32 (search: what is my ip)"', '  type        = string', '}', '',
        'variable "key_name" {', '  description = "Name of an EC2 key pair you already made (optional)"', '  type        = string', '  default     = null', '}');
      var vpcId = has('vpc') ? 'aws_vpc.main.id' : 'data.aws_vpc.default.id';
      F[P + 'ec2.tf'] = J(['# One small web server with nginx. SSH is open only to your IP.',
        has('vpc') ? null : 'data "aws_vpc" "default" {\n  default = true\n}\n',
        'data "aws_ami" "al2023" {', '  most_recent = true', '  owners      = ["amazon"]', '  filter {', '    name   = "name"', '    values = ["al2023-ami-*-x86_64"]', '  }', '}', '',
        'resource "aws_security_group" "web" {', '  name   = "${var.project}-web"', '  vpc_id = ' + vpcId, '',
        '  ingress {', '    description = "HTTP"', '    from_port   = 80', '    to_port     = 80', '    protocol    = "tcp"', '    cidr_blocks = ["0.0.0.0/0"]', '  }',
        '  ingress {', '    description = "SSH from my IP only"', '    from_port   = 22', '    to_port     = 22', '    protocol    = "tcp"', '    cidr_blocks = [var.my_ip_cidr]', '  }',
        '  egress {', '    from_port   = 0', '    to_port     = 0', '    protocol    = "-1"', '    cidr_blocks = ["0.0.0.0/0"]', '  }', '}', '',
        'resource "aws_instance" "web" {', '  ami                    = data.aws_ami.al2023.id', '  instance_type          = "t3.micro"', '  key_name               = var.key_name', '  vpc_security_group_ids = [aws_security_group.web.id]',
        has('vpc') ? '  subnet_id              = aws_subnet.public[0].id' : null,
        '  user_data = <<-EOT', '    #!/bin/bash', '    dnf install -y nginx', '    systemctl enable --now nginx', '  EOT', '',
        '  metadata_options {', '    http_tokens = "required"   # IMDSv2 only', '  }', '  root_block_device {', '    encrypted = true', '  }', '  tags = { Name = "${var.project}-web" }', '}']);
      out.push('output "web_url" {', '  value = "http://${aws_instance.web.public_dns}"', '}', '');
    }
    if (has('s3site')) {
      F[P + 's3site.tf'] = J(['# A private S3 bucket served over HTTPS by CloudFront (Origin Access Control).',
        'resource "aws_s3_bucket" "site" {', '  bucket_prefix = "${var.project}-site-"', '  force_destroy = true', '}', '',
        'resource "aws_s3_bucket_public_access_block" "site" {', '  bucket                  = aws_s3_bucket.site.id', '  block_public_acls       = true', '  block_public_policy     = true', '  ignore_public_acls      = true', '  restrict_public_buckets = true', '}', '',
        'resource "aws_cloudfront_origin_access_control" "site" {', '  name                              = "${var.project}-oac"', '  origin_access_control_origin_type = "s3"', '  signing_behavior                  = "always"', '  signing_protocol                  = "sigv4"', '}', '',
        'resource "aws_cloudfront_distribution" "site" {', '  enabled             = true', '  default_root_object = "index.html"', '  price_class         = "PriceClass_200"', '',
        '  origin {', '    domain_name              = aws_s3_bucket.site.bucket_regional_domain_name', '    origin_id                = "s3"', '    origin_access_control_id = aws_cloudfront_origin_access_control.site.id', '  }', '',
        '  default_cache_behavior {', '    target_origin_id       = "s3"', '    viewer_protocol_policy = "redirect-to-https"', '    allowed_methods        = ["GET", "HEAD"]', '    cached_methods         = ["GET", "HEAD"]', '    compress               = true',
        '    cache_policy_id        = "658327ea-f89d-4fab-a63d-7e88639e58f6"   # AWS managed: CachingOptimized', '  }', '',
        '  restrictions {', '    geo_restriction {', '      restriction_type = "none"', '    }', '  }', '  viewer_certificate {', '    cloudfront_default_certificate = true', '  }', '}', '',
        'resource "aws_s3_bucket_policy" "site" {', '  bucket = aws_s3_bucket.site.id', '  policy = jsonencode({', '    Version = "2012-10-17"', '    Statement = [{',
        '      Effect    = "Allow"', '      Principal = { Service = "cloudfront.amazonaws.com" }', '      Action    = "s3:GetObject"', '      Resource  = "${aws_s3_bucket.site.arn}/*"',
        '      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.site.arn } }', '    }]', '  })', '}']);
      out.push('output "site_bucket" {', '  value = aws_s3_bucket.site.bucket', '}', '', 'output "cf_distribution_id" {', '  value = aws_cloudfront_distribution.site.id', '}', '', 'output "site_url" {', '  value = "https://${aws_cloudfront_distribution.site.domain_name}"', '}', '');
    }
    if (has('oidc')) {
      var gl = o.ci === 'gitlab', host = gl ? 'gitlab.com' : 'token.actions.githubusercontent.com', aud = gl ? 'https://gitlab.com' : 'sts.amazonaws.com';
      v.push('', 'variable "repo" {', '  description = "' + (gl ? 'GitLab project path, like group/project' : 'GitHub repo, like owner/name') + '"', '  type        = string', '  default     = "' + o.repo + '"   # CHANGE', '}');
      var subs = gl ? ['"project_path:${var.repo}:ref_type:branch:ref:' + o.branch + '"'] : ['"repo:${var.repo}:ref:refs/heads/' + o.branch + '"', '"repo:${var.repo}:environment:production"'];
      var allow = has('s3site') ? ['      {', '        Effect   = "Allow"', '        Action   = ["s3:ListBucket"]', '        Resource = aws_s3_bucket.site.arn', '      },',
        '      {', '        Effect   = "Allow"', '        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]', '        Resource = "${aws_s3_bucket.site.arn}/*"', '      },',
        '      {', '        Effect   = "Allow"', '        Action   = ["cloudfront:CreateInvalidation"]', '        Resource = aws_cloudfront_distribution.site.arn', '      }']
        : ['      {', '        Effect   = "Allow"', '        Action   = ["sts:GetCallerIdentity"]   # CHANGE: add only what your pipeline needs', '        Resource = "*"', '      }'];
      F[P + 'oidc.tf'] = J(['# Lets ' + (gl ? 'GitLab CI' : 'GitHub Actions') + ' deploy with short-lived tokens. No AWS keys are stored anywhere.',
        '# If your account already has this OIDC provider, import it instead of creating a second one.',
        'data "tls_certificate" "ci" {', '  url = "https://' + host + '"', '}', '',
        'resource "aws_iam_openid_connect_provider" "ci" {', '  url             = "https://' + host + '"', '  client_id_list  = ["' + aud + '"]', '  thumbprint_list = [data.tls_certificate.ci.certificates[0].sha1_fingerprint]', '}', '',
        'resource "aws_iam_role" "deploy" {', '  name = "${var.project}-ci-deploy"', '  assume_role_policy = jsonencode({', '    Version = "2012-10-17"', '    Statement = [{',
        '      Effect    = "Allow"', '      Principal = { Federated = aws_iam_openid_connect_provider.ci.arn }', '      Action    = "sts:AssumeRoleWithWebIdentity"', '      Condition = {',
        '        StringEquals = { "' + host + ':aud" = "' + aud + '" }', '        StringLike   = { "' + host + ':sub" = [' + subs.join(', ') + '] }', '      }', '    }]', '  })', '}', '',
        'resource "aws_iam_role_policy" "deploy" {', '  name = "deploy"', '  role = aws_iam_role.deploy.id', '  policy = jsonencode({', '    Version = "2012-10-17"', '    Statement = ['].concat(allow).concat(['    ]', '  })', '}']));
      out.push('output "ci_role_arn" {', '  description = "Put this in your CI settings as AWS_ROLE_ARN"', '  value       = aws_iam_role.deploy.arn', '}', '');
    }
    F[P + 'variables.tf'] = J(v);
    F[P + 'outputs.tf'] = out.length ? J(out.slice(0, -1)) : J(['# No outputs for this set.']);
    return F;
  }

  function readme(o, files) {
    var ciName = { github: 'GitHub Actions', gitlab: 'GitLab CI', jenkins: 'Jenkins' }[o.ci];
    var a = ['# ' + o.name + ': pipeline and infrastructure starter', '', 'Made with Qbit (tryqbit.com/devops-starters.html). Plain files: read them, change the values marked `CHANGE`, commit them to your repo.', '',
      '**No keys or passwords go in these files.** ' + (o.deploy === 's3' && o.ci !== 'jenkins' ? 'AWS access uses OIDC: ' + ciName + ' gets a short-lived token for one role, so there is no access key to leak.' : 'Use your CI\'s own secret store for anything secret.'), '',
      '## Files', ''].concat(Object.keys(files).sort().map(function (f) { return '- `' + f + '`'; })).concat(['', '## Steps', '']);
    var n = 1, s = function (t) { a.push((n++) + '. ' + t); };
    if (o.tf.length) {
      s('Install Terraform 1.5+ and sign in to AWS with your own profile (`aws configure sso`).');
      s('`cd terraform` → `terraform init` → `terraform plan`' + (o.tf.indexOf('ec2') >= 0 ? ' (it asks for `my_ip_cidr`: your IP with /32)' : '') + ' → read the plan → `terraform apply`.');
      s('Note the outputs (`terraform output`).');
    }
    if (o.deploy === 's3') {
      if (o.ci === 'github') s('In GitHub: Settings → Secrets and variables → Actions → **Variables**: add `AWS_ROLE_ARN` (ci_role_arn), `SITE_BUCKET` (site_bucket), `CF_DISTRIBUTION_ID` (cf_distribution_id). These are not secrets.');
      if (o.ci === 'gitlab') s('In GitLab: Settings → CI/CD → Variables: add `AWS_ROLE_ARN`, `SITE_BUCKET`, `CF_DISTRIBUTION_ID` from the Terraform outputs.');
      if (o.ci === 'jenkins') s('Give the Jenkins agent an IAM role that may write to the bucket and invalidate the distribution. Set `SITE_BUCKET` and `CF_DISTRIBUTION_ID` as job environment variables.');
    }
    if (o.deploy === 'k8s') {
      s('Apply the app once: `kubectl apply -f k8s/app.yaml`.');
      if (o.ci === 'github') s('Add the repo **secret** `KUBE_CONFIG`: your kubeconfig file encoded with `base64 -w0`. Use a service account that may only update this deployment.');
      if (o.ci === 'gitlab') s('Add `KUBE_CONFIG` as a **File** variable (protected, masked) with a kubeconfig for a limited service account.');
      if (o.ci === 'jenkins') s('Add a Jenkins "Secret file" credential with ID `kubeconfig`, and a "Username with password" credential with ID `registry`.');
    }
    if (o.approval) s(o.ci === 'github' ? 'Settings → Environments → New environment `production` → tick **Required reviewers** and add yourself. Deploys then wait for your OK.' : o.ci === 'gitlab' ? 'The deploy job is manual: open the pipeline and press Play to release.' : 'The Deploy stage waits for someone to press Release.');
    s('Commit and push to `' + o.branch + '`. Pull requests run the tests only; pushes to `' + o.branch + '` also ' + (o.docker ? 'build the image' : 'run') + (o.deploy !== 'none' ? ' and deploy.' : '.'));
    a.push('', '## Check before you rely on it', '', '- Read `terraform plan` before every apply. Resources like CloudFront and EC2 cost money; `terraform destroy` removes them.',
      '- Start in a test account or project. Ask before using company accounts.', '- These files were checked for syntax by Qbit, not run in your account.');
    return J(a);
  }

  function generate(opts) {
    var o = clean(opts), F = {};
    if (o.ci === 'github') F['.github/workflows/ci.yml'] = github(o);
    if (o.ci === 'gitlab') F['.gitlab-ci.yml'] = gitlab(o);
    if (o.ci === 'jenkins') F['Jenkinsfile'] = jenkins(o);
    if (o.docker) F['Dockerfile'] = dockerfile(o);
    if (o.deploy === 'k8s') F['k8s/app.yaml'] = k8s(o);
    if (o.tf.length) Object.assign(F, terraform(o));
    F['README-qbit.md'] = readme(o, F);
    return { files: F, options: o };
  }

  /* ---------- tiny ZIP writer (stored, no compression) ---------- */
  var CRC = (function () { var t = [], c, n, k; for (n = 0; n < 256; n++) { c = n; for (k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { var c = 0xFFFFFFFF; for (var i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function utf8(s) { return new TextEncoder().encode(s); }
  function zip(files, folder) {
    var parts = [], central = [], off = 0;
    var u16 = function (v) { return [v & 255, (v >>> 8) & 255]; }, u32 = function (v) { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; };
    Object.keys(files).forEach(function (p) {
      var name = utf8((folder ? folder + '/' : '') + p), data = utf8(files[p]), c = crc32(data);
      var head = [].concat(u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(c), u32(data.length), u32(data.length), u16(name.length), u16(0));
      parts.push(new Uint8Array(head), name, data);
      central.push([].concat(u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(c), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off)), name);
      off += head.length + name.length + data.length;
    });
    var cdStart = off, cdLen = 0;
    central.forEach(function (x) { var h = Array.isArray(x) ? new Uint8Array(x) : x; parts.push(h); cdLen += h.length; });
    var n = Object.keys(files).length;
    parts.push(new Uint8Array([].concat(u32(0x06054b50), u16(0), u16(0), u16(n), u16(n), u32(cdLen), u32(cdStart), u16(0))));
    return new Blob(parts, { type: 'application/zip' });
  }

  var api = { generate: generate, zip: zip, crc32: crc32 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.QbitStarters = api;
})(typeof window !== 'undefined' ? window : globalThis);
