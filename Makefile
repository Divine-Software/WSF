include variables.mk

help:
	@awk -F ':.*## ' '/^[^\t]+:.*## / { printf "\033[1m%-16s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

all:	build									## Build all packages (alias for build)

prepare:	$(NODE_MODULES)							## Build and install all dependencies

$(NODE_MODULES):package.json modules/*/package.json test_modules/*/package.json website/package.json pnpm-lock.yaml pnpm-workspace.yaml
	pnpm install --frozen-lockfile
	touch $(NODE_MODULES)

build::		prepare								## Build all packages
	$(MAKE) -C modules/uri build-deps
	$(MAKE) -C modules/uri-jdbc-protocol build-deps
	$(MAKE) -C modules/uri-smtp-protocol build-deps
	pnpm exec tsc --build --verbose

lint:		prepare								## Lint all sources with eslint
	-pnpm exec eslint 'modules/*/{src,test}/**/*'

test-compose-up:								## Start test database containers
	docker compose -f test-compose.yaml up -d --wait

test-compose-down:								## Stop and remove test database containers
	docker compose -f test-compose.yaml down

test::		build lint test-compose-up					## Build and run all tests
	mkdir -p coverage
	pnpm exec node $(NODE_TEST_OPTS) 'modules/*/build/test/**/*.test.js'

clean::		test-compose-down						## Clean all build artifacts (but not dependencies)
	rm -rf coverage

distclean::	clean								## Like clean, but also remove all dependencies
	rm -rf node_modules

commit:		prepare								## Commit a change and create a change-log entry for it
	pnpm changeset

release:	pristine prepare						## Bump all package versions and generate change-log.
	pnpm exec changeset version

publish:	pristine clean build test					## Publish all new packages to NPM
	pnpm publish -r --access public
	GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=tag.gpgSign GIT_CONFIG_VALUE_0=true pnpm exec changeset git-tag

pristine:
	@[[ -z "$$(git status --porcelain)" ]] || (git status; false)

clean distclean::
	@for package in $(SUB_PACKAGES); do echo "► $${package} ► $@"; $(MAKE) -C $${package} $@; done

.PHONY:		all prepare build lint test test-compose-up test-compose-down clean distclean commit release publish pristine
