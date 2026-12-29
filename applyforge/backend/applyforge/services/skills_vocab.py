"""Skill vocabulary with aliases, used by the resume parser, the matcher and the answer guard."""

from __future__ import annotations

import re
from functools import lru_cache

# canonical name -> aliases (lower-case). The canonical name itself is always an alias.
SKILLS: dict[str, tuple[str, ...]] = {
    "Python": ("python", "python3"),
    "Java": ("java",),
    "JavaScript": ("javascript", "js", "ecmascript"),
    "TypeScript": ("typescript", "ts"),
    "Go": ("golang", "go lang"),
    "Rust": ("rust",),
    "C++": ("c++", "cpp"),
    "C#": ("c#", "csharp", "c sharp"),
    "Kotlin": ("kotlin",),
    "Swift": ("swift",),
    "Scala": ("scala",),
    "Ruby": ("ruby",),
    "PHP": ("php",),
    "R": ("r programming", "r language"),
    "SQL": ("sql",),
    "Bash": ("bash", "shell scripting", "shell script"),
    "PowerShell": ("powershell",),
    "HTML": ("html", "html5"),
    "CSS": ("css", "css3"),
    "React": ("react", "react.js", "reactjs"),
    "Angular": ("angular", "angularjs"),
    "Vue": ("vue", "vue.js", "vuejs"),
    "Next.js": ("next.js", "nextjs"),
    "Node.js": ("node.js", "nodejs", "node"),
    "Express": ("express", "express.js"),
    "Django": ("django",),
    "Flask": ("flask",),
    "FastAPI": ("fastapi",),
    "Spring Boot": ("spring boot", "springboot"),
    "Spring": ("spring framework",),
    ".NET": (".net", "dotnet", "asp.net"),
    "GraphQL": ("graphql",),
    "REST APIs": ("rest api", "rest apis", "restful", "rest"),
    "gRPC": ("grpc",),
    "Microservices": ("microservices", "microservice"),
    "PostgreSQL": ("postgresql", "postgres"),
    "MySQL": ("mysql",),
    "MongoDB": ("mongodb", "mongo"),
    "Redis": ("redis",),
    "Elasticsearch": ("elasticsearch", "elastic search", "opensearch"),
    "Cassandra": ("cassandra",),
    "DynamoDB": ("dynamodb",),
    "Oracle": ("oracle db", "oracle database", "pl/sql"),
    "SQLite": ("sqlite",),
    "Kafka": ("kafka", "apache kafka"),
    "RabbitMQ": ("rabbitmq",),
    "Spark": ("spark", "pyspark", "apache spark"),
    "Hadoop": ("hadoop",),
    "Airflow": ("airflow", "apache airflow"),
    "Databricks": ("databricks",),
    "Snowflake": ("snowflake",),
    "dbt": ("dbt",),
    "Pandas": ("pandas",),
    "NumPy": ("numpy",),
    "scikit-learn": ("scikit-learn", "sklearn", "scikit learn"),
    "TensorFlow": ("tensorflow",),
    "PyTorch": ("pytorch", "torch"),
    "Keras": ("keras",),
    "Machine Learning": ("machine learning", "ml"),
    "Deep Learning": ("deep learning",),
    "NLP": ("nlp", "natural language processing"),
    "Computer Vision": ("computer vision", "opencv"),
    "LLMs": ("llm", "llms", "large language models", "large language model"),
    "Generative AI": ("generative ai", "genai", "gen ai"),
    "RAG": ("rag", "retrieval augmented generation", "retrieval-augmented generation"),
    "LangChain": ("langchain",),
    "LangGraph": ("langgraph",),
    "Prompt Engineering": ("prompt engineering",),
    "MLOps": ("mlops",),
    "AWS": ("aws", "amazon web services"),
    "Azure": ("azure", "microsoft azure"),
    "GCP": ("gcp", "google cloud", "google cloud platform"),
    "Docker": ("docker",),
    "Kubernetes": ("kubernetes", "k8s"),
    "Helm": ("helm",),
    "Terraform": ("terraform", "opentofu"),
    "Ansible": ("ansible",),
    "Jenkins": ("jenkins",),
    "GitHub Actions": ("github actions",),
    "GitLab CI": ("gitlab ci", "gitlab-ci"),
    "CI/CD": ("ci/cd", "cicd", "ci cd", "continuous integration"),
    "Git": ("git",),
    "Linux": ("linux", "unix"),
    "Prometheus": ("prometheus",),
    "Grafana": ("grafana",),
    "Datadog": ("datadog",),
    "Splunk": ("splunk",),
    "ELK": ("elk", "elk stack", "logstash", "kibana"),
    "SRE": ("sre", "site reliability engineering", "site reliability"),
    "DevOps": ("devops",),
    "Observability": ("observability",),
    "Incident Management": ("incident management",),
    "ServiceNow": ("servicenow",),
    "UiPath": ("uipath",),
    "RPA": ("rpa", "robotic process automation"),
    "MuleSoft": ("mulesoft",),
    "Selenium": ("selenium",),
    "Playwright": ("playwright",),
    "Cypress": ("cypress",),
    "Jest": ("jest",),
    "Pytest": ("pytest",),
    "JUnit": ("junit",),
    "Agile": ("agile", "scrum"),
    "JIRA": ("jira",),
    "System Design": ("system design",),
    "Data Structures": ("data structures", "dsa"),
    "Algorithms": ("algorithms",),
    "OOP": ("oop", "object oriented programming", "object-oriented programming"),
    "Tableau": ("tableau",),
    "Power BI": ("power bi", "powerbi"),
    "Excel": ("excel", "ms excel"),
    "Figma": ("figma",),
    "Android": ("android",),
    "iOS": ("ios",),
    "Flutter": ("flutter",),
    "React Native": ("react native",),
    "OAuth": ("oauth", "oauth2", "oidc", "openid connect"),
    "Security": ("application security", "appsec", "cybersecurity"),
    "MCP": ("mcp", "model context protocol"),
    "Chrome Extensions": ("chrome extension", "chrome extensions"),
}

# Short aliases that are also common English words / letters: only matched in a skills context or exact equality.
_AMBIGUOUS = {
    "go",
    "r",
    "rest",
    "node",
    "ts",
    "js",
    "ml",
    "rag",
    "spring",
    "express",
    "swift",
    "rust",
    "ruby",
    "excel",
    "elk",
    "torch",
    "git",
    "helm",
    "spark",
    "mongo",
    "scala",
    "oracle db",
}


@lru_cache(maxsize=1)
def _alias_index() -> dict[str, str]:
    index: dict[str, str] = {}
    for canonical, aliases in SKILLS.items():
        index[canonical.lower()] = canonical
        for alias in aliases:
            index[alias.lower()] = canonical
    return index


@lru_cache(maxsize=1)
def _pattern() -> re.Pattern[str]:
    aliases = sorted(_alias_index(), key=len, reverse=True)
    body = "|".join(re.escape(a) for a in aliases)
    return re.compile(rf"(?<![A-Za-z0-9+#.-])({body})(?![A-Za-z0-9+#-]|\.[A-Za-z0-9])", re.IGNORECASE)


def normalize_skill(name: str) -> str:
    """Canonical skill name if known, else the trimmed input (keeps user's own skills usable)."""
    clean = re.sub(r"\s+", " ", name).strip()
    return _alias_index().get(clean.lower(), clean)


def extract_skills(text: str, *, strict: bool = True) -> list[str]:
    """Skills mentioned in free text, canonical, de-duplicated, in order of first appearance.

    strict=True skips short ambiguous aliases ("go", "rest", "r") unless written in their canonical case,
    which avoids "go to market" -> Go.
    """
    found: list[str] = []
    for match in _pattern().finditer(text or ""):
        raw = match.group(1)
        alias = raw.lower()
        canonical = _alias_index()[alias]
        if strict and alias in _AMBIGUOUS and raw != canonical and raw.upper() != raw:
            continue
        if alias in {"r", "go"} and raw not in {"R", "Go"}:
            continue
        if canonical not in found:
            found.append(canonical)
    return found


def skill_set(names: list[str]) -> set[str]:
    return {normalize_skill(n).lower() for n in names if n and n.strip()}
