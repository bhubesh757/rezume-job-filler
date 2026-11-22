"""Question model: TF-IDF (word 1-2 grams + char_wb 2-4 grams) -> calibrated LinearSVC, one pipeline per task.

  key model   : question text -> one of the 25 profile keys or "none"
  class model : question text -> QuestionClass (secret / sensitive / eeo / declaration / marketing / normal)

At inference the class prediction is combined with the rule port (ml.question_rules): the stricter of the two wins,
so the model can only make the service more careful, never less.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path

import joblib
from sklearn.calibration import CalibratedClassifierCV
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.model_selection import StratifiedKFold
from sklearn.pipeline import FeatureUnion, Pipeline
from sklearn.svm import LinearSVC

from .dataset import NONE_KEY
from .question_rules import TYPED, rule_class, stricter

SEED = 1337
MODEL_PATH = Path(os.environ.get("AI_MODEL_PATH", Path(__file__).resolve().parents[1] / "models" / "question_model.joblib"))
MODEL_VERSION = 1


def normalize(text: str) -> str:
    text = (text or "").lower().replace("’", "'").replace("*", " ").replace("✱", " ")
    text = re.sub(r"\((required|optional)\)", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def build_pipeline() -> Pipeline:
    features = FeatureUnion([
        ("word", TfidfVectorizer(preprocessor=normalize, analyzer="word", ngram_range=(1, 2), sublinear_tf=True, token_pattern=r"(?u)\b\w+\b")),
        ("char", TfidfVectorizer(preprocessor=normalize, analyzer="char_wb", ngram_range=(2, 4), sublinear_tf=True, min_df=1)),
    ])
    svc = LinearSVC(C=1.0, class_weight="balanced", random_state=SEED, max_iter=20_000)
    clf = CalibratedClassifierCV(svc, method="sigmoid", ensemble=False,
                                 cv=StratifiedKFold(n_splits=3, shuffle=True, random_state=SEED))
    return Pipeline([("features", features), ("clf", clf)])


@dataclass
class KeyPrediction:
    key: str | None  # None when the model says "no profile key"
    confidence: float  # probability of the predicted label


@dataclass
class ClassPrediction:
    qclass: str
    confidence: float
    model_class: str
    rule_class: str


class QuestionModel:
    def __init__(self, key_pipeline: Pipeline, class_pipeline: Pipeline, meta: dict | None = None):
        self.key_pipeline = key_pipeline
        self.class_pipeline = class_pipeline
        self.meta = meta or {}

    # ---- persistence ----
    def save(self, path: Path = MODEL_PATH) -> Path:
        path.parent.mkdir(parents=True, exist_ok=True)
        for pipe in (self.key_pipeline, self.class_pipeline):
            for _, vec in pipe.named_steps["features"].transformer_list:
                if hasattr(vec, "stop_words_"):
                    vec.stop_words_ = None  # pruned-term cache, not used for transform (sklearn docs); keeps the artifact small
        joblib.dump({"version": MODEL_VERSION, "key": self.key_pipeline, "class": self.class_pipeline, "meta": self.meta}, path, compress=3)
        return path

    @classmethod
    def load(cls, path: Path = MODEL_PATH) -> "QuestionModel":
        # Only ever loads the artifact this repo trains (models/ or AI_MODEL_PATH); never a user-supplied file.
        data = joblib.load(path)
        if data.get("version") != MODEL_VERSION:
            raise RuntimeError("Model artifact version mismatch; run train.py.")
        return cls(data["key"], data["class"], data.get("meta"))

    # ---- inference ----
    def predict_keys(self, texts: list[str]) -> list[KeyPrediction]:
        if not texts:
            return []
        probs = self.key_pipeline.predict_proba(texts)
        labels = self.key_pipeline.classes_
        out = []
        for row in probs:
            i = int(row.argmax())
            label = str(labels[i])
            out.append(KeyPrediction(None if label == NONE_KEY else label, float(row[i])))
        return out

    def predict_classes(self, texts: list[str], kinds: list[str] | None = None) -> list[ClassPrediction]:
        if not texts:
            return []
        kinds = kinds or ["text"] * len(texts)
        probs = self.class_pipeline.predict_proba(texts)
        labels = self.class_pipeline.classes_
        out = []
        for text, kind, row in zip(texts, kinds, probs):
            i = int(row.argmax())
            model_class = str(labels[i])
            rules = rule_class(text, kind)
            final = stricter(model_class, rules)
            # Typed answers ("Newsletter email") are not opt-ins: only a choice can be a marketing tick box.
            if final == "marketing" and kind in TYPED:
                final = "normal"
            out.append(ClassPrediction(final, float(row[i]), model_class, rules))
        return out


_cached: QuestionModel | None = None


def get_model() -> QuestionModel:
    global _cached
    if _cached is None:
        if not MODEL_PATH.exists():
            raise RuntimeError(f"Model artifact not found at {MODEL_PATH}. Run: python train.py")
        _cached = QuestionModel.load(MODEL_PATH)
    return _cached
