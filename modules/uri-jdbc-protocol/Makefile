include ../../variables.mk

all:		build

prepare:
	$(MAKE) -C ../.. $@

build:		prepare build-deps
	pnpm exec tsc --build

build-deps:	build/src/DBConnectionBridge.class

build/%.class:	%.java
	mkdir -p $(dir $@) && javac -d $(dir $@) $<

test:		build
	mkdir -p coverage
	pnpm exec node $(NODE_TEST_OPTS) 'build/test/**/*.test.js'

clean:
	rm -rf build coverage

distclean:	clean
	rm -rf node_modules

.PHONY:		all prepare build build-deps test clean distclean
