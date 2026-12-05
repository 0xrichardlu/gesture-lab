# Contributing

Thanks for wanting to make something with your hands. New effects are the most welcome contribution, followed by tuning on real hardware, bug reports and docs.

## Add an effect

1. Pick an idea: one of your own, or an issue labelled [`good first effect`](https://github.com/0xrichardlu/gesture-lab/labels/good%20first%20effect). Comment on the issue so nobody duplicates the work.
2. `npm install && npm run new-effect -- <id> "<Title>" <your-github-name>`
3. Build it with `npm run dev`. You can open `/?synthetic=1#/<id>` to work without a camera; the mouse acts as a hand.
4. Read [docs/CREATING_EFFECTS.md](docs/CREATING_EFFECTS.md): the API, plus what makes an effect feel right.
5. Run `npm run build && npm run smoke`, then open a pull request with a screenshot or a clip.

Your effect gets a card on the home page and is credited to you there and in the README.

## Other contributions

- **Bugs:** please include your browser, OS, GPU if you know it, and what the `fps` counter shows. Press `D` to see the landmarks.
- **Tuning:** gesture thresholds and performance on phones and low-end laptops need real-world testing. Reports with numbers are gold.
- **Code style:** TypeScript, no framework, small files. Comment *why*, not *what*. Shaders live next to the code that uses them.

## Privacy

Never commit or post camera footage of anyone who hasn't agreed to it. For screenshots in PRs and docs, use the no-camera mode.
