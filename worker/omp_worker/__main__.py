import logging
import signal

from .worker import Worker


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    w = Worker()
    signal.signal(signal.SIGTERM, lambda *_: w.stop("stopped"))
    w.run_forever()


if __name__ == "__main__":
    main()
