all:		build

prepare:
	$(MAKE) -C ../.. $@

build:		prepare build-deps
	pnpm exec tsc --build

build-deps:	build/src/private/smtp-connection.js

build/src/private/smtp-connection.js:	node_modules/nodemailer/package.json
	pnpm exec esbuild nodemailer/lib/smtp-connection --bundle --platform=node --format=cjs --target=node22 --outfile=$@

test:		build
	pnpm exec jest

clean:
	rm -rf build coverage

distclean:	clean
	rm -rf node_modules

.PHONY:		all prepare build build-deps test clean distclean
