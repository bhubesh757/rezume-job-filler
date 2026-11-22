"""Train the question model (profile key + question class) and save it to models/question_model.joblib.

    python train.py               # build dataset, report held-out metrics, fit on all data, save
    python train.py --no-save     # metrics only
    python train.py --min-f1 0.8  # exit non-zero when held-out macro-F1 of either task is below the bar

Deterministic: fixed seed for the split, the CV folds and LinearSVC.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from collections import Counter

from sklearn.metrics import accuracy_score, classification_report, f1_score
from sklearn.model_selection import train_test_split

from ml.dataset import build_dataset
from ml.model import MODEL_PATH, SEED, QuestionModel, build_pipeline

TEST_SIZE = 0.25


def split_and_score(texts: list[str], labels: list[str], name: str, verbose: bool) -> dict:
    x_train, x_test, y_train, y_test = train_test_split(texts, labels, test_size=TEST_SIZE, random_state=SEED, stratify=labels)
    pipe = build_pipeline().fit(x_train, y_train)
    pred = pipe.predict(x_test)
    report = classification_report(y_test, pred, output_dict=True, zero_division=0)
    metrics = {
        "task": name,
        "train": len(x_train),
        "test": len(x_test),
        "accuracy": round(float(accuracy_score(y_test, pred)), 4),
        "macro_f1": round(float(f1_score(y_test, pred, average="macro", zero_division=0)), 4),
        "per_class": {k: {m: round(float(v[m]), 3) for m in ("precision", "recall", "f1-score", "support")}
                      for k, v in report.items() if isinstance(v, dict) and k not in ("macro avg", "weighted avg")},
    }
    if verbose:
        print(f"\n=== {name}: {len(x_train)} train / {len(x_test)} held-out ===")
        print(classification_report(y_test, pred, zero_division=0, digits=3))
    return metrics


def train(save: bool = True, verbose: bool = True) -> tuple[QuestionModel, dict]:
    samples = build_dataset()
    key_samples = [s for s in samples if s.key is not None]
    key_texts, key_labels = [s.text for s in key_samples], [s.key for s in key_samples]
    cls_texts, cls_labels = [s.text for s in samples], [s.qclass for s in samples]
    if verbose:
        print(f"dataset: {len(samples)} unique questions ({len(key_samples)} with key labels)")
        print("sources:", dict(Counter(s.source.split(":")[0] for s in samples)))
        print("classes:", dict(Counter(cls_labels)))

    key_metrics = split_and_score(key_texts, key_labels, "profile key", verbose)
    cls_metrics = split_and_score(cls_texts, cls_labels, "question class", verbose)

    # The served model is fit on every labelled example; the held-out numbers above are its honest estimate.
    digest = hashlib.sha256(json.dumps(sorted(zip(cls_texts, cls_labels, [s.key or "" for s in samples]))).encode()).hexdigest()[:16]
    model = QuestionModel(
        build_pipeline().fit(key_texts, key_labels),
        build_pipeline().fit(cls_texts, cls_labels),
        {"seed": SEED, "dataset_sha": digest, "samples": len(samples), "metrics": {"key": key_metrics, "class": cls_metrics}},
    )
    if save:
        path = model.save()
        if verbose:
            print(f"saved {path} ({path.stat().st_size / 1024:.0f} KB)")
    return model, model.meta["metrics"]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-save", action="store_true")
    parser.add_argument("--min-f1", type=float, default=0.0)
    args = parser.parse_args()
    _, metrics = train(save=not args.no_save)
    worst = min(metrics["key"]["macro_f1"], metrics["class"]["macro_f1"])
    print(f"macro-F1: key {metrics['key']['macro_f1']}, class {metrics['class']['macro_f1']}")
    if worst < args.min_f1:
        print(f"FAIL: macro-F1 {worst} is below --min-f1 {args.min_f1}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
