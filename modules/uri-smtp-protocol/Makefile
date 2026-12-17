include ../../variables.mk

all:		build

prepare:
	$(MAKE) -C ../.. $@

build:		prepare build-deps
	pnpm exec tsc --build

build-deps:	build/src/private/smtp-connection.js

build/src/private/smtp-connection.js:	node_modules/nodemailer/package.json
	pnpm exec esbuild nodemailer/lib/smtp-connection --bundle --platform=node --format=esm --target=node22 --outfile=$@

test:		build
	mkdir -p coverage
	pnpm exec node $(NODE_TEST_OPTS) 'build/test/**/*.test.js'

clean:
	rm -rf build coverage

distclean:	clean
	rm -rf node_modules

.PHONY:		all prepare build build-deps test clean distclean
