VERSION := $(shell git describe --tags)

.PHONY: build release clean

build:
	source .env && npm run build
	@echo -e "built \033[32mOK\033[0m"

release: build
	sed -i 's/"version": ".*"/"version": "$(VERSION)"/' package.json
	tar --sort=name --mtime=2020-01-01 -czf dist.tgz dist/

clean:
	find -name '*.tmp' -delete
