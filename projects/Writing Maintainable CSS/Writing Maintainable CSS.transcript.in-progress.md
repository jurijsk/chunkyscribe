# Writing Maintainable CSS

- Language: en
- Model: large-v2
- Diarization: reverb_v2
- Status: in progress (9/55 chunks)
- Speakers detected: 2
- Generated: 2026-05-08T20:52:31.872Z

---

## 0:01 – 1:05 · Wes

Welcome to Syntax. Today, we're talking about writing maintainable CSS. How to structure your project, how to write CSS so that you don't end up with just a dumpster fire of CSS. That's impossible. Your website starts to rot over time. Randomly, you find like the one thing that you can tell when a website has rotting CSS is you see like a Times New Roman sneak out or like a weird font that doesn't belong there. You know, it's like, oh, man, you know that this is this is probably a mess inside. So how do you write maintainable, manageable CSS? What are some good approaches to do? What are some methods as well as what about Tailwind, Utility Frameworks, Atomic CSS, Stylex, Component, Scope CSS? There's different approaches to do. We're going to talk through those as well as maybe some tools to enforce that yourself. My name is Wes Boss. I'm a developer from Canada. With me is Mr. Scott Talinsky, absolute slop master of all CSS, knows what he's talking about here.

## 1:06 – 1:27 · Scott

Yes. Yes, I have been there. I have been there, done that. Man, Wes, speaking of non-slop, I went to dance yesterday, and it was my first dance practice in my 40s. And boy, does that hit different. Boy, does that hit different. That's for sure. I'm feeling it.

## 1:28 – 2:29 · Wes

Oh man, that's great. All right, let's get on into it. First of all, let's talk about what makes CSS manageable or unmanageable. And then we're going to go into the different methods and approaches that you can use, as well as some tips as to how to write good CSS. So first of all, like what causes CSS to be a mess or unmanageable, right? A very high level CSS does not leak into other parts of the website. This is a very clear one. If you are writing some CSS and those styles are accidentally leaked to other parts of the website, or those styles are so broad that you would not be able to take part of a website away, we'll use the word component in this, you should be able to take a component out of your website and render it on a white page, and it should still look mostly the same or entirely the same, right? And if that component only looks that way inside of a specific part of your website, you have a bit of a rat's nest of CSS.

## 2:30 – 3:11 · Scott

Yeah. Man. Which is something that I feel like, you know, with the current landscape of how AI likes to write CSS and things like that, it's definitely a code smell that I think a lot of people will have in their projects. I feel like it's less of an issue these days. Most people are using something in their CSS. Instead of just having one big style.css file and dumping a whole bunch of rules in there, I feel like it's a little bit more maintainable. Most people have some sort of idea of components and hopefully some way to manage that CSS. But even with those things in place, it can

## 3:11 – 3:42 · Wes

still get out of hand. Yeah, and I think a bigger concern these days is having every single component as a tight unit that if you do adjust anything as a global anything, then that tight unit will remain in the old style of things, right? It's like a lack of the cascade is a huge problem. The tight units are a problem. Tight units. Another thing,

## 3:42 – 4:40 · Scott

what makes CSS maintainable is, is it easy to maintain. Updates, edits, this includes being able to find the actual thing. Because there are certainly lots of CSS approaches out there that are so stringent and so hard to use that people end up not being able to do what they want. Right? And you're baked into... This is kind of the thing with design systems as well. With larger companies, you need... The larger the company, the more places that it touches, you need a more strict design system so that you can enforce these things across the thing. And that always comes with a trade-off of like, I'm not actually able to... A good design system will let you do whatever it is that you want. But there certainly is this other spot where if it's too stringent, you're not able to actually implement the design that you're looking for. And then that causes people to sort of step outside and then just quickly do a little hack here and there.

## 4:45 – 5:09 · Wes

Yeah, totally. That's a problem that I have. I'm really good at designing a system, but less good at designing individual unique elements. So for me, my stuff can feel like it's soulless in a system, but I am afraid. I'm afraid, a fire bad of doing a unique thing. I think we're the

## 5:09 – 5:52 · Scott

yin and yang of this. Because you're the system guy. And I love a good system, but I also sometimes find it like, I just want to set a freaking font size on this thing. And the font size is this like 92 line clamp function where I can't figure it out. And I think like those are fine for 90% of use cases, but you should still have a maintainable way to sort of break outside. Even on the Syntax website, I think we ended up... we have those font sizes for most things. But I added a couple of utility classes for simply just changing the font size to something that was outside of that clamp function.

## 5:53 – 6:45 · Wes

Yeah, yeah, totally. For good CSS to be maintainable, it has to be reusable. And this has gotten different now with components, scoping things to components because many times that unit of what is reusable can just be in a component rather than just a class or this or that. But CSS should not be a one-off solution. I actually have this kind of same thing listed as global solutions instead of local solutions. And when I say global, I don't mean in a global.css file It gets imported everywhere. What I mean is that the table CSS shouldn't live in the page admin table component. It should live in a more generic, reusable component and or class that is then able to be used any time you have a table.

## 6:45 – 8:20 · Scott

Yes, exactly. And what that ends up looking like is you find yourself re-implementing a lot of the base elements in HTML, right? You find yourself re-implementing a heading component. Obviously, a table is a very common one, you know, like maybe a section because like those are your base cases that you can then pass in arguments or overwrite values with variables. Now, here's one thought that I have with a lot of CSS that people have is that your CSS needs to embrace the flex. And what I mean by this is writing good CSS means that your CSS will adapt to breakpoints, container sizes, different types of content, wrapping, without too much extra code. Often what I'll see is people are simply just re-implementing the CSS for every single breakpoint, or they have to duplicate their HTML because it's so different from one to another. Where writing media queries and container queries and all that stuff, that is fine. But your media queries should not have to write every single selector and re-implement absolutely everything. They should be flexible enough that when things change, when a component is in a space that has more width or height, or when a breakpoint is much smaller than larger, that the contents will sort of just flex to them. You don't even have to write media queries. Or if you are writing media queries, you are writing container queries, a lot of that work is simply...

